// Messages over HTTP: the room chat and direct messages (send, edit, delete,
// mark read), their paginated history, and the parts every message carries.

import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import { HatId } from './hats.ts';
import { Failure, Nullable, Ok } from './http.ts';
import { AttachmentContext, AttachmentKind, AttachmentState, VoiceNote } from './media.ts';
import { ContactDecision } from './privacy.ts';
import { DirectMessageCall } from './rings.ts';
import { AccountBadge, PublicUser } from './users.ts';

// --- the parts of a message --------------------------------------------------

export const MessageContent = Type.Object({
  version: Type.Literal(1),
  segments: Type.Array(
    Type.Union([
      Type.Object({ type: Type.Literal('text'), text: Type.String() }),
      Type.Object({ type: Type.Literal('link'), href: Type.String(), label: Type.String() }),
      Type.Object({ type: Type.Literal('mention'), userId: Type.String(), label: Type.String() })
    ])
  )
});
export type MessageContent = Static<typeof MessageContent>;

/** The most attachments one message carries. */
export const MAX_ATTACHMENTS = 4;

/**
 * A file on a message: public fields only. `url` is set once it is ready: an
 * image's preview or a file's download.
 */
export const Attachment = Type.Object({
  id: Type.String(),
  context: AttachmentContext,
  order: Type.Number(),
  mimeType: Nullable(Type.String()),
  bytes: Nullable(Type.Number()),
  width: Nullable(Type.Number()),
  height: Nullable(Type.Number()),
  state: AttachmentState,
  url: Nullable(Type.String()),
  /** Absent from servers before 1.6.0, where every attachment is an image. */
  kind: Type.Optional(AttachmentKind),
  /** The stored file name; null for an image. */
  name: Type.Optional(Nullable(Type.String())),
  /** Present on a voice message only; `url` then plays with `<audio>`. */
  voice: Type.Optional(VoiceNote),
  /**
   * On a voice message only: whether the person it was sent to has started
   * playing it. Absent from older servers, which reads as listened.
   */
  voiceListened: Type.Optional(Type.Boolean())
});
export type Attachment = Static<typeof Attachment>;

export const LinkPreview = Type.Object({
  url: Type.String(),
  title: Type.String(),
  description: Type.String(),
  siteName: Type.String(),
  image: Nullable(Type.Object({ key: Type.String(), width: Type.Number(), height: Type.Number() }))
});
export type LinkPreview = Static<typeof LinkPreview>;

export const ReplyPointer = Type.Object({ messageId: Type.String() });
export type ReplyPointer = Static<typeof ReplyPointer>;

/** The quoted message a reply shows; a deleted target is a tombstone. */
export const ReplyPreview = Type.Object({
  messageId: Type.String(),
  deleted: Type.Boolean(),
  author: Type.Optional(Type.Object({ id: Type.Optional(Type.String()), name: Type.Optional(Type.String()) })),
  text: Type.Optional(Type.String()),
  /** The quoted message is a voice message. */
  voice: Type.Optional(Type.Literal(true))
});
export type ReplyPreview = Static<typeof ReplyPreview>;

/** A message failure; a rate limit says when to try again, a room refusal names the room. */
export const MessageFailure = Type.Object({
  ...Failure.properties,
  roomId: Type.Optional(Type.String())
});

export const MessageParams = Type.Object({ roomId: Type.String(), messageId: Type.String() });

// --- the room chat -------------------------------------------------------------

export const RoomMessage = Type.Object({
  authorUserId: Nullable(Type.String()),
  avatarAccent: Nullable(Type.String()),
  avatarColorKey: Type.String(),
  avatarUrl: Nullable(Type.String()),
  /** The author's hat worn in the New Year season (contracts/hats.ts). */
  hat: Type.Optional(Nullable(HatId)),
  createdAt: Type.Number(),
  editedAt: Nullable(Type.Number()),
  expiresAt: Type.Optional(Nullable(Type.Number())),
  id: Type.String(),
  name: Type.String(),
  peerId: Type.String(),
  roomId: Type.String(),
  text: Type.String(),
  content: Type.Optional(Nullable(MessageContent)),
  attachments: Type.Array(Attachment),
  linkPreview: Type.Optional(LinkPreview),
  replyTo: Type.Optional(Nullable(ReplyPointer)),
  replyPreview: Type.Optional(Nullable(ReplyPreview))
});
export type RoomMessage = Static<typeof RoomMessage>;

export const RoomChat = Ok({ messages: Type.Array(RoomMessage), roomId: Type.String() });
export type RoomChat = Static<typeof RoomChat>;

/** A guest proves which live peer writes; an account needs neither field. */
const PeerClaim = {
  peerId: Type.Optional(Type.String()),
  sessionToken: Type.Optional(Type.String())
};

/**
 * Structured content as sent: any object. The send path validates it and
 * answers invalid_message_content or invalid_mention_target itself.
 */
export const ContentInput = Type.Object({}, { additionalProperties: true });

export const PostRoomMessageBody = Type.Object({
  ...PeerClaim,
  name: Type.Optional(Type.String()),
  text: Type.Optional(Type.String()),
  content: Type.Optional(ContentInput),
  attachmentIds: Type.Optional(Type.Array(Type.String(), { maxItems: MAX_ATTACHMENTS })),
  replyTo: Type.Optional(Nullable(ReplyPointer)),
  idempotencyKey: Type.Optional(Type.String())
});
export type PostRoomMessageBody = Static<typeof PostRoomMessageBody>;

export const EditRoomMessageBody = Type.Object({ ...PeerClaim, text: Type.Optional(Type.String()) });
export const DeleteRoomMessageBody = Type.Object(PeerClaim);

export const RoomMessageAnswer = Ok({ message: RoomMessage });
export type RoomMessageAnswer = Static<typeof RoomMessageAnswer>;

export const MessageDeleted = Ok({ deleted: Type.Literal(true) });
export type MessageDeleted = Static<typeof MessageDeleted>;

export const ReadBody = Type.Object({ cursor: Type.Optional(Type.String()) });

/**
 * A read with a cursor moves the durable read point (`advanced`, `cursor`);
 * the older read without one marks everything up to now (`lastReadAt`).
 */
export const RoomRead = Ok({
  advanced: Type.Optional(Type.Boolean()),
  cursor: Type.Optional(Type.String()),
  lastReadAt: Type.Optional(Type.Number()),
  unreadCount: Type.Optional(Type.Number())
});
export type RoomRead = Static<typeof RoomRead>;

// --- direct messages -------------------------------------------------------------

export const InviteStatus = Type.Union([
  Type.Literal('pending'),
  Type.Literal('accepted'),
  Type.Literal('declined'),
  Type.Literal('expired')
]);
export type InviteStatus = Static<typeof InviteStatus>;

/** A room invitation carried by a direct message; its status changes arrive as edits. */
export const DirectMessageInvite = Type.Object({
  roomId: Type.String(),
  roomName: Type.String(),
  status: InviteStatus,
  expiresAt: Nullable(Type.Number())
});
export type DirectMessageInvite = Static<typeof DirectMessageInvite>;

export const DirectMessage = Type.Object({
  id: Type.String(),
  senderId: Type.String(),
  recipientId: Type.String(),
  body: Type.String(),
  createdAt: Nullable(Type.Number()),
  editedAt: Nullable(Type.Number()),
  readAt: Nullable(Type.Number()),
  invite: Nullable(DirectMessageInvite),
  call: Type.Optional(DirectMessageCall),
  attachments: Type.Optional(Type.Array(Attachment)),
  linkPreview: Type.Optional(LinkPreview),
  replyTo: Type.Optional(Nullable(ReplyPointer)),
  replyPreview: Type.Optional(Nullable(ReplyPreview))
});
export type DirectMessage = Static<typeof DirectMessage>;

export const PeerParams = Type.Object({ userId: Type.String() });
export const DirectMessageParams = Type.Object({ userId: Type.String(), messageId: Type.String() });

export const DirectThread = Ok({
  peer: PublicUser,
  messages: Type.Array(DirectMessage),
  muted: Type.Boolean(),
  isFriend: Type.Optional(Type.Boolean()),
  canMessage: Type.Optional(Type.Boolean()),
  messageReason: Type.Optional(ContactDecision),
  canCall: Type.Optional(Type.Boolean())
});
export const DirectContact = Type.Object({
  peer: PublicUser,
  isFriend: Type.Boolean(),
  canMessage: Type.Boolean(),
  messageReason: ContactDecision,
  canCall: Type.Boolean()
});
export type DirectContact = Static<typeof DirectContact>;
export type DirectThread = Static<typeof DirectThread>;

export const ConversationSummary = Type.Object({
  peer: Type.Object({ ...PublicUser.properties, badge: Nullable(AccountBadge) }),
  lastMessage: Type.Object({
    preview: Type.String(),
    kind: Type.Union([Type.Literal('text'), Type.Literal('call'), Type.Literal('attachment')]),
    /** The first live chat file on an attachment-only message, if it has one. */
    fileName: Type.Optional(Type.String()),
    /** A voice message without text; `kind` stays `attachment`. */
    voice: Type.Optional(Type.Literal(true)),
    at: Type.Number(),
    fromMe: Type.Boolean()
  }),
  unreadCount: Type.Integer({ minimum: 0 }),
  isFriend: Type.Boolean(),
  muted: Type.Boolean(),
  canCall: Type.Optional(Type.Boolean())
});
export type ConversationSummary = Static<typeof ConversationSummary>;

export const ConversationList = Ok({ conversations: Type.Array(ConversationSummary) });
export type ConversationList = Static<typeof ConversationList>;

export const SendDirectMessageBody = Type.Object({
  text: Type.Optional(Type.String()),
  attachmentIds: Type.Optional(Type.Array(Type.String(), { maxItems: MAX_ATTACHMENTS })),
  replyTo: Type.Optional(Nullable(ReplyPointer)),
  idempotencyKey: Type.Optional(Type.String())
});
export type SendDirectMessageBody = Static<typeof SendDirectMessageBody>;

export const EditDirectMessageBody = Type.Object({ text: Type.Optional(Type.String()) });
export const InviteAnswerBody = Type.Object({ action: Type.Optional(Type.String()) });

export const DirectMessageAnswer = Ok({ message: DirectMessage });
export type DirectMessageAnswer = Static<typeof DirectMessageAnswer>;

/** A cursor read answers like the room one; the older read counts what it marked. */
export const DirectRead = Ok({
  advanced: Type.Optional(Type.Boolean()),
  cursor: Type.Optional(Type.String()),
  count: Type.Optional(Type.Number())
});
export type DirectRead = Static<typeof DirectRead>;

// --- history pages ---------------------------------------------------------------

/** Which page: the newest, older or newer than a cursor, or the one around it. */
export const HistoryMode = Type.Union([
  Type.Literal('latest'),
  Type.Literal('before'),
  Type.Literal('after'),
  Type.Literal('around')
]);
export type HistoryMode = Static<typeof HistoryMode>;

export const HistoryQuery = Type.Object({
  mode: Type.Optional(Type.String()),
  limit: Type.Optional(Type.String()),
  cursor: Type.Optional(Type.String()),
  /** With mode=around and no cursor: the page around this message. */
  messageId: Type.Optional(Type.String())
});

/** Older room messages have plain text instead of structured content. */
export const HistoryContent = Type.Union([
  MessageContent,
  Type.Object({ type: Type.Literal('text'), text: Type.String() })
]);

export const ReactionSummary = Type.Object({
  emoji: Type.String(),
  count: Type.Number(),
  reactedByMe: Type.Boolean(),
  revision: Type.String()
});
export type ReactionSummary = Static<typeof ReactionSummary>;

const HistoryMessageFields = {
  id: Type.String(),
  createdAt: Nullable(Type.Number()),
  content: HistoryContent,
  editedAt: Type.Optional(Nullable(Type.Number())),
  attachments: Type.Optional(Type.Array(Attachment)),
  linkPreview: Type.Optional(LinkPreview),
  replyTo: Type.Optional(Nullable(ReplyPointer)),
  replyPreview: Type.Optional(Nullable(ReplyPreview)),
  /** The reactions when the page was read; realtime events keep them current after that. */
  reactions: Type.Optional(Type.Array(ReactionSummary)),
  /** Opaque: where to page from. */
  cursor: Type.String(),
  /** Opaque: what to send to mark the conversation read up to here. */
  readCursor: Type.String()
};

export const RoomHistoryMessage = Type.Object({
  ...HistoryMessageFields,
  kind: Type.Literal('room'),
  author: Type.Object({
    userId: Nullable(Type.String()),
    peerId: Type.String(),
    name: Type.String(),
    avatarColorKey: Nullable(Type.String()),
    avatarUrl: Nullable(Type.String()),
    avatarAccent: Nullable(Type.String()),
    hat: Type.Optional(Nullable(HatId))
  }),
  expiresAt: Type.Optional(Nullable(Type.Number()))
});
export type RoomHistoryMessage = Static<typeof RoomHistoryMessage>;

const DirectMessageLegacyMetadata = Type.Object({
  kind: Type.Optional(Type.Literal('room-invite')),
  roomId: Type.Optional(Type.String()),
  roomName: Type.Optional(Type.String()),
  status: Type.Optional(InviteStatus),
  expiresAt: Type.Optional(Nullable(Type.Number())),
  linkPreview: Type.Optional(LinkPreview)
});

const DirectMessageCallMetadata = Type.Object({
  kind: Type.Literal('voice-call'),
  call: DirectMessageCall,
  linkPreview: Type.Optional(LinkPreview)
});
export const DirectMessageMetadata = Type.Union([DirectMessageLegacyMetadata, DirectMessageCallMetadata]);
export type DirectMessageMetadata = Static<typeof DirectMessageMetadata>;

export function callMetadataOf(metadata: unknown): DirectMessageCall | undefined {
  if (!Value.Check(DirectMessageCallMetadata, metadata)) return undefined;
  return metadata.call;
}

export const DirectHistoryMessage = Type.Object({
  ...HistoryMessageFields,
  kind: Type.Literal('dm'),
  author: Type.Object({ userId: Type.String() }),
  recipientId: Type.String(),
  readAt: Type.Optional(Nullable(Type.Number())),
  metadata: Type.Optional(Nullable(DirectMessageMetadata))
});
export type DirectHistoryMessage = Static<typeof DirectHistoryMessage>;

function HistoryPage<Message extends typeof RoomHistoryMessage | typeof DirectHistoryMessage>(message: Message) {
  return Type.Object({
    contractVersion: Type.Literal(1),
    mode: HistoryMode,
    messages: Type.Array(message),
    pageInfo: Type.Object({
      before: Type.Optional(Type.String()),
      after: Type.Optional(Type.String()),
      around: Type.Optional(Type.String()),
      hasMoreBefore: Type.Boolean(),
      hasMoreAfter: Type.Boolean()
    })
  });
}

export const RoomHistoryPage = HistoryPage(RoomHistoryMessage);
export type RoomHistoryPage = Static<typeof RoomHistoryPage>;

export const DirectHistoryPage = Type.Object({
  ...HistoryPage(DirectHistoryMessage).properties,
  contact: Type.Optional(DirectContact)
});
export type DirectHistoryPage = Static<typeof DirectHistoryPage>;

export const DirectHistoryFailure = Type.Object({
  ...Failure.properties,
  messageReason: Type.Optional(ContactDecision)
});

// --- search and photos -----------------------------------------------------------

export const DM_SEARCH_MIN_LENGTH = 2;
export const DM_SEARCH_MAX_LENGTH = 100;
export const DM_SEARCH_PAGE_SIZE = 30;
export const DM_SEARCH_SNIPPET_MAX_LENGTH = 160;
export const DM_MEDIA_PAGE_SIZE = 30;

/** The service names what is wrong with `q`, so every field is optional here. */
export const DirectSearchQuery = Type.Object({
  q: Type.Optional(Type.String()),
  cursor: Type.Optional(Type.String()),
  /** Searches one conversation only. */
  peerId: Type.Optional(Type.String())
});

export const DirectSearchItem = Type.Object({
  messageId: Type.String(),
  peer: ConversationSummary.properties.peer,
  fromMe: Type.Boolean(),
  /** At most DM_SEARCH_SNIPPET_MAX_LENGTH characters around the first match, on one line. */
  snippet: Type.String(),
  createdAt: Type.Number()
});
export type DirectSearchItem = Static<typeof DirectSearchItem>;

/** Newest first; `nextCursor` is null on the last page. */
export const DirectSearchPage = Ok({ items: Type.Array(DirectSearchItem), nextCursor: Nullable(Type.String()) });
export type DirectSearchPage = Static<typeof DirectSearchPage>;

export const DirectMediaQuery = Type.Object({ cursor: Type.Optional(Type.String()) });

export const DirectMediaItem = Type.Object({
  messageId: Type.String(),
  /** When the message was sent. */
  createdAt: Type.Number(),
  attachment: Attachment
});
export type DirectMediaItem = Static<typeof DirectMediaItem>;

/** A conversation's photos, newest message first; `nextCursor` is null on the last page. */
export const DirectMediaPage = Ok({ items: Type.Array(DirectMediaItem), nextCursor: Nullable(Type.String()) });
export type DirectMediaPage = Static<typeof DirectMediaPage>;

// --- reactions ---------------------------------------------------------------------

/** A message's reactions: `type` is 'room' or 'dm', `conversationId` the room or the peer. */
export const ReactionParams = Type.Object({
  type: Type.String(),
  conversationId: Type.String(),
  messageId: Type.String()
});

export const ReactionSummaries = Ok({ summaries: Type.Array(ReactionSummary) });
export type ReactionSummaries = Static<typeof ReactionSummaries>;

/** How many messages one request may ask reactions for. */
export const MAX_REACTION_BATCH = 100;

export const ReactionBatchParams = Type.Object({ type: Type.String(), conversationId: Type.String() });

/** Comma-separated message ids. */
export const ReactionBatchQuery = Type.Object({ ids: Type.String({ maxLength: 4096 }) });

/** By message id; a message the viewer may not see, or one without reactions, is absent. */
export const ReactionBatch = Ok({ messages: Type.Record(Type.String(), Type.Array(ReactionSummary)) });
export type ReactionBatch = Static<typeof ReactionBatch>;

/** Sets the viewer's reaction on or off; replaying the same state changes nothing. */
export const ReactionBody = Type.Object({ emoji: Type.Optional(Type.String()), active: Type.Optional(Type.Boolean()) });
export const ReactionSet = Ok({ summary: ReactionSummary });
export type ReactionSet = Static<typeof ReactionSet>;

export const ReactorsQuery = Type.Object({
  emoji: Type.Optional(Type.String()),
  cursor: Type.Optional(Type.String()),
  limit: Type.Optional(Type.String())
});

export const Reactor = Type.Object({
  userId: Type.String(),
  displayName: Type.String(),
  avatarUrl: Nullable(Type.String())
});
export type Reactor = Static<typeof Reactor>;

/** One page of who reacted with an emoji; `nextCursor` is null on the last page. */
export const ReactorList = Type.Object({ reactors: Type.Array(Reactor), nextCursor: Nullable(Type.String()) });
export type ReactorList = Static<typeof ReactorList>;

export const ReactorPage = Ok(ReactorList.properties);
export type ReactorPage = Static<typeof ReactorPage>;

// --- pins ------------------------------------------------------------------------------

export const PinnedMessage = Type.Object({
  messageId: Type.String(),
  pinnedBy: Type.String(),
  pinnedByName: Type.String(),
  pinnedAt: Nullable(Type.Number()),
  author: Type.Object({ peerId: Type.String(), userId: Nullable(Type.String()), name: Type.String() }),
  text: Type.String(),
  content: Nullable(MessageContent),
  createdAt: Nullable(Type.Number())
});
export type PinnedMessage = Static<typeof PinnedMessage>;

/** Every pin answer is the room's whole list, so a client never reconciles a partial update. */
export const PinList = Ok({ pins: Type.Array(PinnedMessage), count: Type.Number() });
export type PinList = Static<typeof PinList>;
