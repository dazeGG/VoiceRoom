// Direct messages between friends: the thread, sending (attachments,
// replies, delivery outbox and idempotency in one transaction), answering a
// room invitation, editing, deleting and marking read. Checks run in the
// order the legacy handlers ran them.

import type { AccountMessage } from '../../realtime/account-events.ts';
import type {
  ConversationSummary,
  DirectMessage as DirectMessageView,
  DirectRead
} from '@voiceroom/shared/contracts/messages';
import type { PublicUser } from '@voiceroom/shared/contracts/users';
import { publicUser } from '../account/user-records.ts';
import { isStoredDirectMessage } from '../social/social-records.ts';
import type { SocialUser } from '../social/social-views.ts';
import { messageRefusal, type authorizeMessage, type createContactService } from '../social/contact.service.ts';
import type { ContactFacts } from '../social/contact.policy.ts';
import { cleanMessageText, messageFingerprint, normalizeAttachmentIds } from './message-input.ts';
import { sendUnitOfWork, type DbClient, type SendDelivery } from './message-send.ts';
import type { DirectReplyTarget } from './reply.repository.ts';
import type { AttachmentRepository } from '../media/attachment.repository.ts';
import { isDirectRecipient, isDirectSender } from './direct-message.policy.ts';
import { attachmentVoice } from '../media/attachment.policy.ts';
import {
  revokeAttachmentsOnDelete,
  type DeleteUnitOfWork,
  type CleanupJobs,
  type RevocableAttachments
} from '../media/attachment-revocation.service.ts';
import type { RateCheck } from '../../lib/rate-limit.ts';
import { DomainError } from '../../platform/http/domain-error.ts';

type Status<T extends string> = T extends string ? { status: T } : never;
type RateLimited = { status: 'rate_limited'; retryAfterSeconds: number };
/** What a read answers besides `ok`: how far a cursor got, or how many were marked. */
type ReadResult = Omit<DirectRead, 'ok'>;

/** A direct message as the store reads it: the contract shape plus what stays server-side. */
export type DirectMessage = DirectMessageView & { idempotencyReplay?: boolean; deletedAt?: number | null };

export interface DirectMessageStore {
  listConversations(userId: string): Promise<ConversationSummary[]>;
  listThread(input: { userId: string; peerId: string }): Promise<DirectMessage[]>;
  markRead(input: { userId: string; peerId: string }): Promise<{ count: number }>;
  sendMessage(input: {
    senderId: string;
    recipientId: string;
    body: string;
    replyToMessageId: string | null;
    beforeUnitOfWork: ((client: DbClient) => Promise<{ replay: true; message: DirectMessage } | null>) | null;
    unitOfWork: ((client: DbClient, inserted: DirectMessage) => Promise<void>) | null;
  }): Promise<DirectMessage>;
  getMessage(userId: string, peerId: string, messageId: string): Promise<DirectMessage | null>;
  respondInvite(input: {
    messageId: string;
    recipientId: string;
    status: 'accepted' | 'declined';
  }): Promise<DirectMessage | null>;
  softDeleteMessage(messageId: string, options?: { unitOfWork?: DeleteUnitOfWork | null }): Promise<unknown>;
  editMessage(input: {
    messageId: string;
    senderId: string;
    recipientId: string;
    body: string;
    authorize: (facts: ContactFacts | null) => void;
  }): Promise<DirectMessage | null>;
}

type Projection = (
  context: 'dm',
  message: DirectMessage,
  options?: { userId: string; peerId: string }
) => Promise<DirectMessage>;

export interface DirectMessagesDeps {
  messages(): { direct: DirectMessageStore };
  readService(): {
    advanceDm(input: { cursor: string; peerId: string; userId: string }): Promise<ReadResult>;
  };
  contactStatus: ReturnType<typeof createContactService>['status'];
  authorizeMessage(client: DbClient, sender: string, recipient: string): ReturnType<typeof authorizeMessage>;
  authorizeMessageEdit(this: void, facts: ContactFacts | null): void;
  recordPairMessage(client: DbClient, sender: string, recipient: string, startedAsStrangers: boolean): Promise<void>;
  /**
   * Runs inside every person's send, after the message is stored, in its
   * transaction. The support inbox records the person's thread here, so
   * messaging never imports support.
   */
  afterDirectMessage?(client: DbClient, message: DirectMessage): Promise<void>;
  /** The id of the official VoiceRoom account, the sender of staff answers. */
  officialAccountId: string;
  /**
   * With the pair lock taken: why the official account may not answer this
   * person now (no live conversation, account gone), or null.
   */
  authorizeOfficialReply(client: DbClient, recipientId: string): Promise<Error | null>;
  /** The same for an alert to staff, which needs no conversation yet. */
  authorizeOfficialAlert(client: DbClient, recipientId: string): Promise<Error | null>;
  /** A person's new message to the official account is committed. Must not throw; nobody waits for it. */
  officialAccountMessaged?(sender: SocialUser): void;
  findUser(userId: string): Promise<SocialUser | null>;
  isDmMuted(userId: string, peerUserId: string): Promise<boolean>;
  roomExists(roomId: string): Promise<boolean>;
  expireRoomInvitations(senderId: string, roomId: string): Promise<unknown>;
  limiter: RateCheck;
  media(): {
    attachments: RevocableAttachments &
      Pick<AttachmentRepository, 'findById' | 'markListened'> & {
        bindReady(input: Parameters<AttachmentRepository['bindReady']>[0], client: DbClient): Promise<unknown>;
      };
    jobs: CleanupJobs;
  } | null;
  replies(): {
    lockDirectTarget(input: {
      userId: string;
      peerId: string;
      messageId: string;
      client: DbClient;
    }): Promise<DirectReplyTarget | null>;
  };
  delivery(): SendDelivery | null;
  projectMedia: Projection;
  projectReply: Projection;
  directEmit: boolean;
  /** Sends to both participants unless the conversation was deleted meanwhile. */
  broadcastDirectMessage(message: DirectMessage, type?: 'dm-message' | 'dm.message.edited'): Promise<boolean>;
  invalidateTyping(userId: string, peerId?: string): void;
  notifyUser(userId: string, event: AccountMessage): void;
  callMessageDeleted?(recipientId: string, senderId: string): void;
  /** The recipient's notification and push, unless they muted the sender. */
  notifyRecipient(recipientId: string, sender: SocialUser, message: DirectMessage): Promise<unknown>;
  scheduleLinkPreview(input: {
    messageId: string;
    senderId: string;
    recipientId: string;
    text: string;
    edited?: boolean;
  }): void;
}

export function cleanDmText(value: unknown): string {
  return cleanMessageText(value, 2_000);
}

// The stored shape is stricter than the service's, so a message that passes it is one.
function isReplayedMessage(value: unknown): value is DirectMessage {
  return isStoredDirectMessage(value);
}

export interface SendInput {
  text: unknown;
  attachmentIds: unknown;
  replyTo: unknown;
  replyToMessageId: string;
  idempotencyKey: string;
}

export function createDirectMessagesService(deps: DirectMessagesDeps) {
  function rateLimited(userId: string): RateLimited | null {
    const rate = deps.limiter.check(userId);
    return rate.allowed ? null : { status: 'rate_limited', retryAfterSeconds: rate.retryAfterSeconds };
  }

  // Opening the thread clears the unread badge and lets the peer see the read.
  async function thread(
    user: SocialUser,
    peerId: string
  ): Promise<
    | ({ status: 'listed'; peer: PublicUser; messages: DirectMessage[]; muted: boolean } & Omit<
        NonNullable<Awaited<ReturnType<DirectMessagesDeps['contactStatus']>>>,
        'canRead'
      >)
    | Status<'user_not_found'>
  > {
    const [peer, contact] = await Promise.all([deps.findUser(peerId), deps.contactStatus(user.id, peerId)]);
    if (!peer || !contact) return { status: 'user_not_found' };
    const { canRead, peer: _profile, ...permissions } = contact;
    if (!canRead && permissions.messageReason !== 'allowed') throw messageRefusal(permissions.messageReason);
    const stored = await deps.messages().direct.listThread({ userId: user.id, peerId });
    const messages = await Promise.all(
      stored.map(async (message) =>
        deps.projectReply('dm', await deps.projectMedia('dm', message), { userId: user.id, peerId })
      )
    );
    const read = await deps.messages().direct.markRead({ userId: user.id, peerId });
    if (read.count > 0) deps.notifyUser(peerId, { type: 'dm-read', userId: user.id });
    return {
      status: 'listed',
      peer: publicUser(peer),
      messages,
      muted: await deps.isDmMuted(user.id, peerId),
      ...permissions
    };
  }

  async function send(
    sender: SocialUser,
    recipientId: string,
    input: SendInput
  ): Promise<
    | { status: 'sent'; message: DirectMessage }
    | RateLimited
    | Status<'invalid_attachments' | 'reply_unavailable' | 'empty' | 'media_unavailable'>
  > {
    const limited = rateLimited(sender.id);
    if (limited) return limited;

    const text = cleanDmText(input.text);
    const attachmentIds = normalizeAttachmentIds(input.attachmentIds);
    const { replyToMessageId, idempotencyKey } = input;
    if (attachmentIds === null) return { status: 'invalid_attachments' };
    if (input.replyTo != null && !replyToMessageId) return { status: 'reply_unavailable' };
    if (!text && attachmentIds.length === 0) return { status: 'empty' };

    const media = attachmentIds.length > 0 ? deps.media() : null;
    if (attachmentIds.length > 0 && !media) return { status: 'media_unavailable' };
    const replies = replyToMessageId ? deps.replies() : null;
    let startedAsStrangers = false;
    const send = sendUnitOfWork({
      delivery: deps.delivery(),
      idempotencyKey,
      actor: { type: 'account', id: sender.id },
      conversation: { type: 'dm', id: recipientId },
      fingerprint: messageFingerprint({ text, attachmentIds, replyToMessageId }),
      isStored: isReplayedMessage,
      replayMissing: 'The idempotent replay holds no direct message',
      authorize: async (client) => {
        const authorization = await deps.authorizeMessage(client, sender.id, recipientId);
        startedAsStrangers = authorization.startedAsStrangers;
        return authorization.refusal;
      },
      lockReply: replies
        ? (client) =>
            replies.lockDirectTarget({ userId: sender.id, peerId: recipientId, messageId: replyToMessageId, client })
        : null,
      bindAttachments: media
        ? (client, inserted) =>
            media.attachments.bindReady(
              {
                ownerId: sender.id,
                context: 'dm',
                messageId: inserted.id,
                attachmentIds,
                // The diagnostics file goes to VoiceRoom and nowhere else.
                allowDiagnostics: recipientId === deps.officialAccountId
              },
              client
            )
        : null,
      afterInsert: async (client, inserted) => {
        await deps.recordPairMessage(client, sender.id, recipientId, startedAsStrangers);
        await deps.afterDirectMessage?.(client, inserted);
      },
      outboxMessage: (inserted) => inserted
    });

    const stored = await deps.messages().direct.sendMessage({
      senderId: sender.id,
      recipientId,
      body: text,
      replyToMessageId: replyToMessageId || null,
      beforeUnitOfWork: send.beforeUnitOfWork,
      unitOfWork: send.unitOfWork
    });
    if (!stored.idempotencyReplay) deps.invalidateTyping(sender.id, startedAsStrangers ? undefined : recipientId);
    const projectedBase = await deps.projectMedia('dm', stored);
    const message = stored.idempotencyReplay
      ? await deps.projectReply('dm', projectedBase, { userId: sender.id, peerId: recipientId })
      : { ...projectedBase, replyPreview: send.replyPreview() };
    if (!stored.idempotencyReplay) {
      // To the recipient and the sender's other tabs; clients dedupe by id.
      // Nobody reads the official account's notifications: staff see the inbox.
      if (deps.directEmit && (await deps.broadcastDirectMessage(message)) && recipientId !== deps.officialAccountId) {
        await deps.notifyRecipient(recipientId, sender, message);
      }
      deps.scheduleLinkPreview({ messageId: stored.id, senderId: sender.id, recipientId, text });
      if (recipientId === deps.officialAccountId) deps.officialAccountMessaged?.(sender);
    }
    return { status: 'sent', message };
  }

  // Staff answer a person as VoiceRoom from the admin app. Only into a live
  // conversation the person started, under the pair lock like every writer,
  // rate-limited per staff member. The message is an ordinary DM from the
  // official account: who on staff wrote it stays with the caller's
  // `afterInsert` (the support inbox's side table), never in the payload.
  // An Idempotency-Key is scoped to the staff member, so a retried answer is
  // stored and delivered once.
  async function sendAsOfficial(input: {
    staffId: string;
    recipientId: string;
    body: unknown;
    idempotencyKey?: string;
    afterInsert?: (client: DbClient, inserted: DirectMessage) => Promise<unknown>;
  }): Promise<{ status: 'sent'; message: DirectMessage } | RateLimited | Status<'empty' | 'official_missing'>> {
    const limited = rateLimited(`staff:${input.staffId}`);
    if (limited) return limited;
    const text = cleanDmText(input.body);
    if (!text) return { status: 'empty' };
    const sender = await deps.findUser(deps.officialAccountId);
    if (!sender) return { status: 'official_missing' };
    const { recipientId } = input;
    const send = sendUnitOfWork({
      delivery: deps.delivery(),
      idempotencyKey: input.idempotencyKey ?? '',
      actor: { type: 'account', id: `staff:${input.staffId}` },
      conversation: { type: 'dm', id: recipientId },
      fingerprint: messageFingerprint({ text, attachmentIds: [], replyToMessageId: '' }),
      isStored: isReplayedMessage,
      replayMissing: 'The idempotent replay holds no direct message',
      authorize: (client) => deps.authorizeOfficialReply(client, recipientId),
      lockReply: null,
      bindAttachments: null,
      afterInsert: async (client, inserted) => {
        await deps.recordPairMessage(client, sender.id, recipientId, false);
        await input.afterInsert?.(client, inserted);
      },
      outboxMessage: (inserted) => inserted
    });
    const stored = await deps.messages().direct.sendMessage({
      senderId: sender.id,
      recipientId,
      body: text,
      replyToMessageId: null,
      beforeUnitOfWork: send.beforeUnitOfWork,
      unitOfWork: send.unitOfWork
    });
    const message = await deps.projectMedia('dm', stored);
    if (stored.idempotencyReplay) return { status: 'sent', message };
    // Like any DM: the live event, then the notification and push.
    if (deps.directEmit && (await deps.broadcastDirectMessage(message))) {
      await deps.notifyRecipient(recipientId, sender, message);
    }
    deps.scheduleLinkPreview({ messageId: stored.id, senderId: sender.id, recipientId, text });
    return { status: 'sent', message };
  }

  // VoiceRoom itself writes to a staff member: an ordinary DM with its
  // notification and push. No staff member sends it, so no rate limit, and
  // its admin-app link gets no preview.
  async function notifyAsOfficial(input: {
    recipientId: string;
    body: string;
  }): Promise<Status<'sent' | 'empty' | 'official_missing'>> {
    const text = cleanDmText(input.body);
    if (!text) return { status: 'empty' };
    const sender = await deps.findUser(deps.officialAccountId);
    if (!sender) return { status: 'official_missing' };
    const { recipientId } = input;
    const send = sendUnitOfWork({
      delivery: deps.delivery(),
      idempotencyKey: '',
      actor: { type: 'account', id: sender.id },
      conversation: { type: 'dm', id: recipientId },
      fingerprint: messageFingerprint({ text, attachmentIds: [], replyToMessageId: '' }),
      isStored: isReplayedMessage,
      replayMissing: 'The idempotent replay holds no direct message',
      authorize: (client) => deps.authorizeOfficialAlert(client, recipientId),
      lockReply: null,
      bindAttachments: null,
      afterInsert: (client) => deps.recordPairMessage(client, sender.id, recipientId, false),
      outboxMessage: (inserted) => inserted
    });
    const stored = await deps.messages().direct.sendMessage({
      senderId: sender.id,
      recipientId,
      body: text,
      replyToMessageId: null,
      beforeUnitOfWork: send.beforeUnitOfWork,
      unitOfWork: send.unitOfWork
    });
    const message = await deps.projectMedia('dm', stored);
    if (deps.directEmit && (await deps.broadcastDirectMessage(message))) {
      await deps.notifyRecipient(recipientId, sender, message);
    }
    return { status: 'sent' };
  }

  // The invited recipient accepts or declines a room invitation stored as a
  // DM; the updated message fans out as an edit so both timelines converge.
  async function respondInvite(
    user: SocialUser,
    peerId: string,
    messageId: string,
    action: 'accepted' | 'declined'
  ): Promise<
    | { status: 'answered'; message: DirectMessage }
    | Status<'not_found' | 'not_invited' | 'room_gone' | 'already_answered'>
  > {
    const current = await deps.messages().direct.getMessage(user.id, peerId, messageId);
    if (!current || !current.invite) return { status: 'not_found' };
    if (current.recipientId !== user.id) return { status: 'not_invited' };
    if (action === 'accepted' && !(await deps.roomExists(current.invite.roomId))) {
      await deps.expireRoomInvitations(current.senderId, current.invite.roomId);
      return { status: 'room_gone' };
    }
    const message = await deps.messages().direct.respondInvite({ messageId, recipientId: user.id, status: action });
    if (!message) return { status: 'already_answered' };
    await deps.broadcastDirectMessage(message, 'dm.message.edited');
    return { status: 'answered', message };
  }

  // A cursor advances the durable read point; without one everything up to
  // now is read. A refused cursor throws a DomainError that carries its
  // own status and code; any other failure is a server error. Both reach the
  // central error handler unchanged.
  async function markRead(
    userId: string,
    peerId: string,
    cursor: unknown
  ): Promise<{ status: 'read'; result: ReadResult }> {
    if (typeof cursor === 'string' && cursor) {
      const result = await deps.readService().advanceDm({ cursor, peerId, userId });
      deps.notifyUser(peerId, { type: 'dm-read', userId });
      return { status: 'read', result };
    }
    const result = await deps.messages().direct.markRead({ userId, peerId });
    if (result.count > 0) deps.notifyUser(peerId, { type: 'dm-read', userId });
    return { status: 'read', result: { count: result.count } };
  }

  // The recipient started playing a voice message. Only the first time is
  // stored and told to both people; anyone else learns nothing about it.
  async function listenVoice(
    userId: string,
    peerId: string,
    attachmentId: string
  ): Promise<Status<'listened' | 'not_found'>> {
    const attachments = deps.media()?.attachments;
    if (!attachments) return { status: 'not_found' };
    const attachment = await attachments.findById(attachmentId);
    const messageId = attachment?.directMessageId;
    if (!attachment || !messageId || attachment.deletedAt || !attachmentVoice(attachment))
      return { status: 'not_found' };
    const message = await deps.messages().direct.getMessage(userId, peerId, messageId);
    if (!message || !isDirectRecipient(message, userId)) return { status: 'not_found' };
    if (await attachments.markListened(attachment.id)) {
      deps.notifyUser(userId, { type: 'dm.voice.listened', peerId, messageId, attachmentId: attachment.id });
      deps.notifyUser(peerId, { type: 'dm.voice.listened', peerId: userId, messageId, attachmentId: attachment.id });
    }
    return { status: 'listened' };
  }

  // A deleted message takes its attachments with it, so their files are
  // cleaned up and stop counting toward the sender's quota.
  function softDelete(messageId: string): Promise<unknown> {
    return deps.messages().direct.softDeleteMessage(messageId, {
      unitOfWork: revokeAttachmentsOnDelete(deps.media(), 'dm', messageId)
    });
  }

  // Only the sender deletes, and it is gone for both sides. Each side indexes
  // the event by the other participant's id.
  async function remove(
    userId: string,
    peerId: string,
    messageId: string
  ): Promise<Status<'deleted' | 'not_found' | 'not_sender'>> {
    const current = await deps.messages().direct.getMessage(userId, peerId, messageId);
    if (!current) return { status: 'not_found' };
    if (!isDirectSender(current, userId)) return { status: 'not_sender' };
    if (!(await softDelete(messageId))) return { status: 'not_found' };
    deps.notifyUser(peerId, { type: 'dm.message.deleted', messageId, peerUserId: userId });
    deps.notifyUser(userId, { type: 'dm.message.deleted', messageId, peerUserId: peerId });
    if (current.call) deps.callMessageDeleted?.(peerId, userId);
    return { status: 'deleted' };
  }

  // The service operator removes a reported message; the caller has already
  // checked the platform administrator. Both sides see it go like a deletion
  // by the sender.
  async function removeAsOperator({
    senderId,
    recipientId,
    messageId
  }: {
    senderId: string;
    recipientId: string;
    messageId: string;
  }): Promise<Status<'deleted' | 'not_found'>> {
    const current = await deps.messages().direct.getMessage(senderId, recipientId, messageId);
    if (!current || !isDirectSender(current, senderId)) return { status: 'not_found' };
    if (!(await softDelete(messageId))) return { status: 'not_found' };
    deps.notifyUser(recipientId, { type: 'dm.message.deleted', messageId, peerUserId: senderId });
    deps.notifyUser(senderId, { type: 'dm.message.deleted', messageId, peerUserId: recipientId });
    if (current.call) deps.callMessageDeleted?.(recipientId, senderId);
    return { status: 'deleted' };
  }

  async function edit(
    userId: string,
    peerId: string,
    messageId: string,
    rawText: unknown
  ): Promise<
    | { status: 'edited'; message: DirectMessage }
    | RateLimited
    | Status<'empty' | 'not_found' | 'not_sender' | 'invitation'>
  > {
    const text = cleanDmText(rawText);
    if (!text) return { status: 'empty' };
    const current = await deps.messages().direct.getMessage(userId, peerId, messageId);
    if (!current) return { status: 'not_found' };
    if (!isDirectSender(current, userId)) return { status: 'not_sender' };
    if (current.call) throw new DomainError('message_edit_forbidden', 403, 'Voice call entries cannot be edited');
    if (current.invite) return { status: 'invitation' };
    const limited = rateLimited(userId);
    if (limited) return limited;
    const message = await deps.messages().direct.editMessage({
      messageId,
      senderId: userId,
      recipientId: peerId,
      body: text,
      authorize: deps.authorizeMessageEdit
    });
    if (!message) return { status: 'not_found' };
    deps.scheduleLinkPreview({ messageId, senderId: userId, recipientId: peerId, text, edited: true });
    await deps.broadcastDirectMessage(message, 'dm.message.edited');
    return { status: 'edited', message };
  }

  const listConversations = (userId: string) => deps.messages().direct.listConversations(userId);

  return {
    listConversations,
    thread,
    send,
    sendAsOfficial,
    notifyAsOfficial,
    respondInvite,
    markRead,
    listenVoice,
    remove,
    removeAsOperator,
    edit
  };
}

export type DirectMessagesService = ReturnType<typeof createDirectMessagesService>;
