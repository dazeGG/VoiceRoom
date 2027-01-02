import crypto from 'node:crypto';
import type { RingSnapshot } from '@voiceroom/shared/contracts/rings';
import type { SocialUser } from '../social/social-views.ts';
import { notificationActor } from '../social/social-views.ts';
import type { AccountMessage } from '../../realtime/account-events.ts';
import type { DirectMessage } from '../messaging/direct-messages.service.ts';
import type { PushPayload, PushContext } from '../notifications/notification-dispatch.ts';
import type { PushContext as TransportContext } from '../../lib/push-service.ts';
import { shouldDeliverPush } from '../../lib/push-service.ts';
import { pushSender } from '../notifications/push-sender.policy.ts';
import type { RingRepository, RingAction } from './ring.repository.ts';

export interface RingServiceDeps {
  repository(): RingRepository;
  invalidateTyping(userId: string, peerId?: string): void;
  findUser(userId: string): Promise<SocialUser | null>;
  findRoom(roomId: string): Promise<{ id: string; name?: string; emoji?: string } | null>;
  notifyUser(userId: string, event: AccountMessage): void;
  /** Answers the Ring's pending invitation DM; null when it is no longer pending. */
  answerInvitation(input: {
    messageId: string;
    recipientId: string;
    status: 'accepted' | 'declined';
  }): Promise<DirectMessage | null>;
  /** The Web Push with preferences applied; the caller starts it. Null when none is due. */
  prepareWebPush(userId: string, payload: PushPayload, context: PushContext): Promise<(() => Promise<unknown>) | null>;
  /** Runs emit while the invitation message still exists, ordered with conversation deletion. */
  whileMessageLive(message: { id: string; senderId: string; recipientId: string }, emit: () => void): Promise<boolean>;
  nativePush(userId: string, payload: unknown, context: TransportContext): Promise<unknown>;
  preferences(userId: string): Promise<{
    doNotDisturb?: boolean;
    mutedPeerIds: string[];
    mutedRoomIds?: string[];
    privateNotifications?: boolean;
  }>;
  ttlMs: number;
  windowMs: number;
  maxCount: number;
}
export function createRingService(deps: RingServiceDeps) {
  async function create(
    caller: SocialUser,
    roomId: string,
    userId: string,
    clientRequestId: string = crypto.randomUUID()
  ) {
    const result = await deps.repository().create({
      callerUserId: caller.id,
      recipientUserId: userId,
      roomId,
      clientRequestId,
      ttlMs: deps.ttlMs,
      cooldownMs: deps.maxCount === 0 ? 0 : deps.windowMs,
      limit: deps.maxCount
    });
    if (result.status !== 'rung' || result.replay) return result;
    deps.invalidateTyping(caller.id, result.startedAsStrangers ? undefined : userId);
    const room = result.room;
    // The transaction has committed. Failures here must not undo the stored
    // invitation; clients can replay its request ID to recover the snapshot.
    const push = await deps.prepareWebPush(
      userId,
      {
        type: 'ring',
        title: `${caller.displayName || caller.login || 'Друг'} зовёт вас`,
        body: room?.name ? `Комната «${room.name}»` : 'Присоединиться к комнате',
        privateBody: 'Вас зовут в голосовую комнату.',
        copy: {
          title: { key: 'ringTitle', args: { actor: caller.displayName || caller.login || '' } },
          body: room?.name ? { key: 'ringRoom', args: { room: room.name } } : { key: 'ringJoin' },
          privateBody: { key: 'ringPrivate' }
        },
        tag: `ring:${caller.id}:${roomId}`,
        dedupeKey: `ring:${result.ring.id}:1:${userId}`,
        url: `/r/${encodeURIComponent(roomId)}`,
        expiresAt: result.ring.expiresAt,
        sender: pushSender(caller),
        titleNamesSender: true
      },
      { expiresAt: result.ring.expiresAt, skipNative: true, peerUserId: caller.id, roomId }
    );
    const message = result.message;
    const emit = () => {
      deps.notifyUser(userId, {
        type: 'ring.incoming',
        fromUser: notificationActor(caller),
        room: { id: roomId, name: room?.name || '', emoji: room?.emoji || '' },
        expiresAt: result.ring.expiresAt
      });
      if (message) {
        deps.notifyUser(userId, { type: 'dm-message', message });
        deps.notifyUser(caller.id, { type: 'dm-message', message });
      }
      if (push) void push();
    };
    // A conversation deletion right after the commit cancels the invitation and
    // erases its message; the cue, the message and the push must not follow it.
    if (message) await deps.whileMessageLive(message, emit);
    else emit();
    return result;
  }
  async function act(ringId: string, actorUserId: string, action: RingAction, ip = ''): Promise<RingSnapshot | null> {
    const ring = await deps.repository().act({ ringId, actorUserId, action, ip });
    // The recipient's answer to the Ring is their answer to its invitation DM too.
    // Expiry and cancellation leave the invitation pending. A replayed answer
    // finds it answered already and emits nothing.
    const answer =
      action === 'accept' && ring?.state === 'accepted'
        ? 'accepted'
        : action === 'decline' && ring?.state === 'declined'
          ? 'declined'
          : null;
    if (ring && answer) {
      const message = await deps.answerInvitation({
        messageId: ring.inviteMessageId,
        recipientId: ring.recipientUserId,
        status: answer
      });
      if (message) {
        const event: AccountMessage = { type: 'dm.message.edited', message };
        await deps.whileMessageLive(message, () => {
          deps.notifyUser(ring.recipientUserId, event);
          deps.notifyUser(ring.callerUserId, event);
        });
      }
    }
    return ring;
  }
  async function drainOnce(): Promise<boolean> {
    const repository = deps.repository();
    const job = await repository.claim();
    if (!job) return false;
    try {
      const ring = await repository.current(job);
      if (!ring) {
        await repository.finish(job);
        return true;
      }
      const nativeData: Record<string, string> = {
        ringId: ring.id,
        recipientUserId: job.recipient_user_id,
        ringRevision: String(ring.revision)
      };
      if (job.kind === 'terminal') {
        nativeData.ringState = ring.state;
        await deps.nativePush(
          job.recipient_user_id,
          { type: 'ring.state', url: '', dedupeKey: `ring:${ring.id}:${ring.revision}:${job.recipient_user_id}` },
          { expiresAt: job.deadline.getTime(), nativeData, strictFailures: true, strictPartialFailures: true }
        );
      } else {
        const preferences = await deps.preferences(job.recipient_user_id);
        if (!shouldDeliverPush(preferences, { peerUserId: ring.callerUserId, roomId: ring.roomId })) {
          await repository.finish(job);
          return true;
        }
        const current = await repository.act({ ringId: ring.id, actorUserId: ring.recipientUserId, action: 'status' });
        if (current?.state !== 'pending') {
          await repository.finish(job);
          return true;
        }
        const [caller, room] = await Promise.all([deps.findUser(ring.callerUserId), deps.findRoom(ring.roomId)]);
        nativeData.fromUserId = ring.callerUserId;
        nativeData.fromName = caller?.displayName || caller?.login || '';
        nativeData.roomId = ring.roomId;
        if (!preferences.privateNotifications) {
          nativeData.roomName = room?.name || '';
          nativeData.roomEmoji = room?.emoji || '';
        }
        // Revalidate immediately before transport: an earlier terminal job can
        // otherwise overtake this pending delivery. Native tombstones also
        // reject an in-flight initial push arriving after a terminal signal.
        if (!(await repository.current(job))) {
          await repository.finish(job);
          return true;
        }
        await deps.nativePush(
          job.recipient_user_id,
          {
            type: 'ring',
            copy: {
              title: { key: 'ringTitle', args: { actor: caller?.displayName || caller?.login || '' } },
              body: room?.name ? { key: 'ringRoom', args: { room: room.name } } : { key: 'ringJoin' },
              privateBody: { key: 'ringPrivate' }
            },
            notificationPrivate: Boolean(preferences.privateNotifications),
            title: `${caller?.displayName || caller?.login || 'Друг'} зовёт вас`,
            body: preferences.privateNotifications
              ? 'Вас зовут в голосовую комнату.'
              : room?.name
                ? `Комната «${room.name}»`
                : 'Присоединиться к комнате',
            url: `/r/${encodeURIComponent(ring.roomId)}`,
            expiresAt: ring.expiresAt,
            dedupeKey: `ring:${ring.id}:1:${ring.recipientUserId}`
          },
          { expiresAt: job.deadline.getTime(), nativeData, strictFailures: true, strictPartialFailures: true }
        );
      }
      await repository.finish(job);
    } catch (error) {
      await repository.finish(job, true);
      throw error;
    }
    return true;
  }
  return { create, act, drainOnce, maintenance: () => deps.repository().maintenance() };
}
export type RingService = ReturnType<typeof createRingService>;
