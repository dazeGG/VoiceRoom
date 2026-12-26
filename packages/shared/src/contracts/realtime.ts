// The realtime (WebSocket /api/ws) protocol: every command a client may send
// and every event the server pushes, each with the TypeBox schema of its
// payload. The API checks each command against its schema before handling it
// (realtime.ts validateClientCommand) and builds events only through
// buildServerEnvelope; the web checks each frame it receives against its
// schema (parseServerFrame) before it switches over ServerEvent. A frame is
// `{ id?, type, payload }`, and a refusal is the `error` frame.

import { Type, type Static, type TSchema } from 'typebox';
import { LoginAlert } from './account.ts';
import {
  NativeVoiceFailureCode,
  NativeVoiceFallbackReason,
  NativeVoiceGeneration,
  NativeVoiceMediaSources,
  NativeVoicePreference,
  NativeVoiceStage,
  VoiceReceiveEngine
} from './admission.ts';
import { AdminReportsEvent } from './admin.ts';
import { DesktopMemory } from './desktop-telemetry.ts';
import { HatId, HatsUpdatedEvent } from './hats.ts';
import { Nullable } from './http.ts';
import { DirectMessage, DirectMessageInvite, PinnedMessage, ReactionSummary, RoomMessage } from './messages.ts';
import { NotificationPreferences } from './notifications.ts';
import { AccountPrivacy } from './privacy.ts';
import { CallIncoming, CallMissedUpdated, CallSnapshot, CallVoiceJoin } from './rings.ts';
import {
  CpuPressure,
  LobbyRoom,
  NetworkLevel,
  ProcessingRelief,
  PublicPeer,
  RoomRelationship,
  VoiceCause
} from './rooms.ts';
import { PublicUser, UserId } from './users.ts';
import { VoiceDiagnosticsPoll } from './voice-measurements.ts';

/** The room or direct conversation a message belongs to. */
export const ConversationRef = Type.Object({
  type: Type.Union([Type.Literal('room'), Type.Literal('dm')]),
  id: Type.String()
});
export type ConversationRef = Static<typeof ConversationRef>;

/** A frame of one type: its optional request id, its type and its payload. */
function Frame<const Type extends string, Payload extends TSchema>(type: Type, payload: Payload) {
  return Type.Object({ id: Type.Optional(Type.String()), type: Type.Literal(type), payload });
}

// What a client names in a command. These are the shapes the API hands out,
// so a value outside them was never one of its rooms, peers or sessions.
const RoomId = Type.String({ pattern: '^[A-Za-z0-9_-]{3,48}$' });
const PeerId = Type.String({ pattern: '^[A-Za-z0-9_-]{8,80}$' });
const SessionToken = Type.String({ pattern: '^[A-Za-z0-9_-]{32,128}$' });

export const TypingActivity = Type.Union([Type.Literal('typing'), Type.Literal('emoji')]);
export type TypingActivity = Static<typeof TypingActivity>;

export const RoomTypist = Type.Object({ peerId: Type.String(), userId: Nullable(Type.String()), name: Type.String() });
export type RoomTypist = Static<typeof RoomTypist>;

/** A room peer as the lobby's room card shows it. */
export const RoomPeerSummary = Type.Object({
  id: Type.String(),
  accountUserId: Type.Optional(Type.String()),
  avatarAccent: Type.Optional(Nullable(Type.String())),
  avatarColorKey: Type.String(),
  avatarUrl: Type.Optional(Nullable(Type.String())),
  hat: Type.Optional(Nullable(HatId)),
  muted: Type.Boolean(),
  name: Type.String()
});
export type RoomPeerSummary = Static<typeof RoomPeerSummary>;

/** The lobby's live room card: who is there and what is new. */
export const RoomRealtimeSummary = Type.Object({
  roomId: Type.String(),
  avatarUrl: Type.Optional(Nullable(Type.String())),
  name: Type.String(),
  isStatic: Type.Boolean(),
  relationship: RoomRelationship,
  peers: Type.Number(),
  visiblePeers: Type.Array(RoomPeerSummary),
  hiddenPeerCount: Type.Number(),
  lastMessageAt: Type.Optional(Nullable(Type.Number())),
  unreadCount: Type.Optional(Type.Number())
});
export type RoomRealtimeSummary = Static<typeof RoomRealtimeSummary>;

// --- client → server ---------------------------------------------------------------

/** What joining or leaving voice proves: the peer and its session in the room. */
export const VoiceTarget = Type.Object({ roomId: RoomId, peerId: PeerId, sessionToken: SessionToken });
export type VoiceTarget = Static<typeof VoiceTarget>;

export const GUEST_AVATAR_MAX_LENGTH = 24 * 1024;
export const GUEST_AVATAR_PATTERN = '^data:image/(?:webp|png);base64,[A-Za-z0-9+/]+=*$';
const GuestAvatar = Type.String({ pattern: GUEST_AVATAR_PATTERN, maxLength: GUEST_AVATAR_MAX_LENGTH });
export const GUEST_AVATAR_ACCENT_PATTERN = '^#[0-9a-fA-F]{6}$';
const GuestAvatarAccent = Type.String({ pattern: GUEST_AVATAR_ACCENT_PATTERN });

/** The fields of its own peer a client may change; each one present is applied. */
export const PeerPatch = Type.Object({
  name: Type.Optional(Type.String()),
  guestAvatar: Type.Optional(Nullable(GuestAvatar)),
  guestAvatarAccent: Type.Optional(Nullable(GuestAvatarAccent)),
  muted: Type.Optional(Type.Boolean()),
  deafened: Type.Optional(Type.Boolean()),
  camera: Type.Optional(Type.Boolean()),
  screen: Type.Optional(Type.Boolean()),
  screenAudio: Type.Optional(Type.Boolean()),
  screenProfileId: Type.Optional(Type.String()),
  screenStreamId: Type.Optional(Type.String()),
  viewedScreenPeerId: Type.Optional(Nullable(Type.String())),
  /**
   * A client's own read of its connection, from before the server judged the
   * room (room.voice.report). Still accepted from tabs of that release, and
   * ignored.
   */
  network: Type.Optional(NetworkLevel)
});
export type PeerPatch = Static<typeof PeerPatch>;

// Counts over one stats poll: a poll that ran late (a hidden tab) covers more
// than its 3 seconds, so the bound leaves room for minutes of it.
const PollCount = Type.Integer({ minimum: 0, maximum: 100_000_000 });
const PollMs = Nullable(Type.Number({ minimum: 0, maximum: 600_000 }));

/** One speaker as this client heard it over the poll; see voice-quality.ts HeardCounts. */
export const HeardPoll = Type.Object({
  peerId: PeerId,
  packets: PollCount,
  lost: PollCount,
  concealedSamples: PollCount,
  gaps: PollCount
});
export type HeardPoll = Static<typeof HeardPoll>;

export { VoiceReceiveEngine } from './admission.ts';

/** Cumulative for the stay, repeated so a missed poll can be recovered. */
export const NativeVoiceTelemetry = Type.Object({
  started: Type.Optional(Type.Literal(true)),
  handedOff: Type.Optional(Type.Literal(true)),
  fallback: Type.Optional(NativeVoiceFallbackReason),
  /**
   * The precise reason, when `fallback` only approximates it (NativeVoiceOwnerFallbackCause). A pattern, not
   * an enum: a newer client's value must not refuse the frame.
   */
  cause: Type.Optional(Type.String({ pattern: '^[a-z_]{1,40}$' })),
  code: Type.Optional(NativeVoiceFailureCode)
});
export type NativeVoiceTelemetry = Static<typeof NativeVoiceTelemetry>;

/** Native receive counts cover all selected microphones without per-speaker attribution. */
export const NativeHeardPoll = Type.Object({
  concealedSamples: HeardPoll.properties.concealedSamples,
  gaps: HeardPoll.properties.gaps,
  /** Total audio samples across the measured native receive streams, including concealment. Omitted when unknown. */
  playedSamples: Type.Optional(PollCount)
});
export type NativeHeardPoll = Static<typeof NativeHeardPoll>;

/** How the media reaches the server: UDP, TCP, or through a TURN relay. */
export const VoiceTransport = Type.Union([Type.Literal('udp'), Type.Literal('tcp'), Type.Literal('relay')]);
export type VoiceTransport = Static<typeof VoiceTransport>;

/**
 * Whether this peer's microphone reached its encoder over the poll. Sound that
 * never reaches the encoder is lost no packet, so the uplink counts cannot show
 * it. `deliveredMs` falling behind `expectedMs` with `contextMs` keeping up says
 * the capture ran and gave nothing; with `contextMs` behind too, the capture
 * itself stopped. Absent while the microphone is muted, and where the browser
 * does not count it.
 */
export const MicPoll = Type.Object({
  expectedMs: PollCount,
  deliveredMs: PollCount,
  contextMs: PollCount,
  /** How often the client rebuilt the capture, or the media connection, for a stalled microphone. */
  reopens: PollCount,
  replacements: PollCount
});
export type MicPoll = Static<typeof MicPoll>;

const PollPct = Nullable(Type.Number({ minimum: 0, maximum: 100 }));

/**
 * How the computer did over the poll: VoiceRoom's share and the whole system's
 * (the desktop app only, null elsewhere), the pressure at the moment (null where
 * the browser cannot tell), and whether the call is on the lighter noise
 * suppression the overload switched it to. Absent where none of it is known.
 */
export const CpuPoll = Type.Object({
  appPct: PollPct,
  systemPct: PollPct,
  pressure: Nullable(CpuPressure),
  relieved: Type.Boolean()
});
export type CpuPoll = Static<typeof CpuPoll>;

export const AppWindowState = Type.Enum(['visible', 'hidden', 'covered']);
export type AppWindowState = Static<typeof AppWindowState>;

const PlayoutSeconds = Type.Number({ minimum: 0, maximum: 86_400 });
/** Deltas over one poll, summed before calculating the minute's share. */
export const PlayoutPoll = Type.Object({
  totalSeconds: PlayoutSeconds,
  synthesizedSeconds: PlayoutSeconds,
  events: PollCount
});
export type PlayoutPoll = Static<typeof PlayoutPoll>;

const ReliefPoll = Type.Object({
  ...ProcessingRelief.properties,
  id: Type.String({ format: 'uuid' })
});
export type ReliefPoll = Static<typeof ReliefPoll>;
export const RELIEF_POLL_MAX = 8;
const ReliefResults = Type.Optional(Type.Array(ReliefPoll, { maxItems: RELIEF_POLL_MAX }));

const DESKTOP_VERSION_PATTERN = '^[0-9][0-9A-Za-z.+-]{0,39}$';
const desktopVersionPattern = new RegExp(DESKTOP_VERSION_PATTERN);

export function normalizeDesktopShellVersion(value: unknown): string | null {
  return typeof value === 'string' && desktopVersionPattern.test(value) ? value : null;
}

const JoinMs = Type.Integer({ minimum: 0, maximum: 600_000 });

/**
 * How one join went, in milliseconds since it started: when the microphone was
 * open, the token came, the voice server connected and the microphone was
 * published. Kept with the stay, whose minutes say its round trip.
 */
export const JoinTiming = Type.Object({
  microphoneMs: JoinMs,
  tokenMs: JoinMs,
  connectMs: JoinMs,
  publishMs: JoinMs,
  totalMs: JoinMs
});
export type JoinTiming = Static<typeof JoinTiming>;

/**
 * One stats poll of a peer in voice: what it heard of each speaker since the
 * previous poll, its own uplink and its round trip. The server judges the room
 * from these (voice-quality.ts judgeVoice) and answers with room.voice.quality.
 */
export const VoicePoll = Type.Object({
  ...VoiceTarget.properties,
  rttMs: PollMs,
  /** Null with this hint means the same RTT source has not produced a new measurement yet. */
  rttUnchanged: Type.Optional(Type.Literal(true)),
  /** The average time a played sample waited in the jitter buffer over the poll. */
  jitterBufferMs: PollMs,
  /** Audio packets sent, and those the server reported it never got. */
  uplink: Type.Object({ packets: PollCount, lost: PollCount }),
  transport: Nullable(VoiceTransport),
  heard: Type.Array(HeardPoll, { maxItems: 64 }),
  receiveEngine: Type.Optional(VoiceReceiveEngine),
  nativeHeard: Type.Optional(NativeHeardPoll),
  nativeVoice: Type.Optional(NativeVoiceTelemetry),
  diagnostics: Type.Optional(VoiceDiagnosticsPoll),
  mic: Type.Optional(MicPoll),
  cpu: Type.Optional(CpuPoll),
  memory: Type.Optional(DesktopMemory),
  windowState: Type.Optional(AppWindowState),
  playout: Type.Optional(PlayoutPoll),
  /** Present even before the first action so the API can distinguish legacy relief flags. */
  relief: ReliefResults,
  /** On the first poll after a join. */
  joinTiming: Type.Optional(JoinTiming)
});
export type VoicePoll = Static<typeof VoicePoll>;

/** Strip the optional extension until the current socket confirms support. */
export function voicePollForSocket(poll: VoicePoll, supported: boolean): VoicePoll {
  if (supported) return poll;
  const { diagnostics: _diagnostics, nativeHeard, ...legacy } = poll;
  return nativeHeard
    ? { ...legacy, nativeHeard: { concealedSamples: nativeHeard.concealedSamples, gaps: nativeHeard.gaps } }
    : legacy;
}

/** A video source the server's media budget counts. */
export const MediaKind = Type.Union([Type.Literal('screen'), Type.Literal('camera')]);
export type MediaKind = Static<typeof MediaKind>;

/**
 * The answer to room.media.request, sent with the request's id. A grant may
 * carry a lower screen profile than the one asked for when the server is busy.
 */
export const MediaGrant = Type.Union([
  Type.Object({
    roomId: Type.String(),
    kind: MediaKind,
    granted: Type.Literal(true),
    profileId: Type.Optional(Type.String())
  }),
  Type.Object({
    roomId: Type.String(),
    kind: MediaKind,
    granted: Type.Literal(false),
    reason: Type.Literal('server_busy')
  }),
  Type.Object({
    roomId: Type.String(),
    kind: MediaKind,
    granted: Type.Literal(false),
    reason: Type.Literal('room_screens_full'),
    maxRoomScreens: Type.Number()
  })
]);
export type MediaGrant = Static<typeof MediaGrant>;

export const MEET_CHAT_MAX_BYTES = 2048;

/** Every command the server handles, as a frame schema. Persistent chat and DM sends travel over HTTP. */
export const ClientCommandFrames = {
  hello: Frame('hello', Type.Object({})),
  ping: Frame('ping', Type.Object({ at: Type.Number() })),
  'room.preview.subscribe': Frame('room.preview.subscribe', Type.Object({ roomId: RoomId })),
  'room.preview.unsubscribe': Frame('room.preview.unsubscribe', Type.Object({ roomId: RoomId })),
  'call.voice.join': Frame('call.voice.join', CallVoiceJoin),
  /** `guestId` is the browser's lasting guest id (see normalizeGuestId); the API keeps it only for guests. */
  'room.join': Frame(
    'room.join',
    Type.Object({
      ...VoiceTarget.properties,
      name: Type.String(),
      guestAvatar: Type.Optional(GuestAvatar),
      guestAvatarAccent: Type.Optional(GuestAvatarAccent),
      guestId: Type.Optional(Type.String()),
      explicit: Type.Optional(Type.Boolean()),
      /** The client rejoins a seat it already held (a reconnect), so it never takes the call from another tab or device. */
      resume: Type.Optional(Type.Boolean()),
      /** The client's IANA time zone; the 1 January hat reads the local hour from it. Invalid or absent means Europe/Moscow. */
      timeZone: Type.Optional(Type.String({ maxLength: 64 })),
      /** The desktop shell's own version, available before the first stats poll. */
      desktopVersion: Type.Optional(Type.String({ pattern: DESKTOP_VERSION_PATTERN })),
      /** This renderer understands the native voice receive stage. */
      nativeVoiceReceive: Type.Optional(Type.Literal(true)),
      /** This renderer also handles policy revocations during an active stay. */
      nativeVoicePolicyUpdates: Type.Optional(Type.Literal(true)),
      /** This receiver can render versioned media owners as their logical room peer. */
      nativeVoiceOwnerV2: Type.Optional(Type.Literal(true)),
      nativeVoiceMixedV1: Type.Optional(Type.Literal(true)),
      nativeVoiceH264Receive: Type.Optional(Type.Literal(true)),
      nativeVoicePreference: Type.Optional(NativeVoicePreference),
      /** Random browser/application installation id, independent of the signed-in account. */
      clientId: Type.Optional(
        Type.String({ pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' })
      )
    })
  ),
  'room.leave': Frame(
    'room.leave',
    Type.Object({ ...VoiceTarget.properties, relief: ReliefResults, nativeVoice: Type.Optional(NativeVoiceTelemetry) })
  ),
  'room.peer.update': Frame('room.peer.update', Type.Object({ ...VoiceTarget.properties, patch: PeerPatch })),
  /** Every stats poll while in voice; never answered on its own. */
  'room.voice.report': Frame('room.voice.report', VoicePoll),
  /** Asked before a screen share or a camera starts; answered with room.media.grant. */
  'room.media.request': Frame(
    'room.media.request',
    Type.Object({ ...VoiceTarget.properties, kind: MediaKind, profileId: Type.Optional(Type.String()) })
  ),
  'meet.chat.send': Frame('meet.chat.send', Type.Object({ text: Type.String() })),
  /** A notice without an activity comes from a client older than the emoji picker and means typing. */
  'room.chat.typing': Frame(
    'room.chat.typing',
    Type.Object({ roomId: RoomId, activity: Type.Optional(TypingActivity) })
  ),
  'dm.typing': Frame('dm.typing', Type.Object({ userId: UserId, activity: Type.Optional(TypingActivity) }))
};
type ClientCommandFrames = typeof ClientCommandFrames;

export type ClientCommandType = keyof ClientCommandFrames;
export type ClientCommands = { [Type in ClientCommandType]: Static<ClientCommandFrames[Type]>['payload'] };
export type ClientCommand = {
  [Type in ClientCommandType]: { id?: string; type: Type; payload: ClientCommands[Type] };
}[ClientCommandType];

// --- server → client ---------------------------------------------------------------

/** Someone a notification is about, trimmed to what the notification shows. */
export const NotificationActor = Type.Object({
  id: Type.String(),
  displayName: Type.Optional(Type.String()),
  login: Type.Optional(Type.String()),
  avatarColorKey: Type.Optional(Type.String()),
  avatarAccent: Type.Optional(Nullable(Type.String())),
  avatarUrl: Type.Optional(Nullable(Type.String()))
});
export type NotificationActor = Static<typeof NotificationActor>;

export const NotificationMessageBrief = Type.Object({
  id: Type.String(),
  body: Type.String(),
  createdAt: Type.Number(),
  /** App-generated invitation copy is rendered locally instead of translating its stored body. */
  invite: Type.Optional(DirectMessageInvite),
  /** A voice message without text. */
  voice: Type.Optional(Type.Literal(true))
});
export type NotificationMessageBrief = Static<typeof NotificationMessageBrief>;

export const NotificationRoomContext = Type.Object({
  roomId: Type.String(),
  name: Type.Optional(Type.String()),
  avatarUrl: Type.Optional(Nullable(Type.String()))
});
export type NotificationRoomContext = Static<typeof NotificationRoomContext>;

/** A room as a preview or the room screen first sees it. */
const NativeVoiceCompanions = Type.Object({
  version: Type.Literal(1),
  companions: Type.Array(Type.Object({ identity: Type.String(), peerId: PeerId }))
});
export type NativeVoiceCompanions = Static<typeof NativeVoiceCompanions>;

/** Each full snapshot names the current server-authorized media owner for a room seat. */
export const NativeVoiceOwners = Type.Object({
  version: Type.Literal(2),
  mediaRevision: Type.Integer({ minimum: 0 }),
  revision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
  owners: Type.Array(
    Type.Object({
      identity: Type.String({ pattern: '^[A-Za-z0-9_-]{8,80}#owner[.][0-9a-f]{32}$' }),
      peerId: PeerId,
      rawVideo: Type.Optional(
        Type.Array(Type.Union([Type.Literal('camera'), Type.Literal('screen_share')]), {
          minItems: 1,
          maxItems: 1,
          uniqueItems: true
        })
      ),
      media: Type.Optional(
        Type.Object({
          identity: Type.String({ pattern: '^[A-Za-z0-9_-]{8,80}#media[.][0-9a-f]{32}$' }),
          sources: NativeVoiceMediaSources
        })
      )
    })
  )
});
export type NativeVoiceOwners = Static<typeof NativeVoiceOwners>;

const NativeVoiceCapability = Type.Object({
  version: Type.Literal(1),
  stage: NativeVoiceStage,
  generation: NativeVoiceGeneration,
  defaultEnabled: Type.Optional(Type.Boolean()),
  mixedV1: Type.Optional(Type.Literal(true)),
  ownerV2: Type.Optional(Type.Literal(true))
});

export const RoomSnapshot = Type.Object({
  roomId: Type.String(),
  room: LobbyRoom,
  peers: Type.Array(PublicPeer),
  recentMessages: Type.Array(RoomMessage),
  /** When the current voice session started (first live peer), null while the room is empty. */
  voiceActiveSince: Nullable(Type.Number()),
  mode: Type.Union([Type.Literal('preview'), Type.Literal('active')]),
  nativeVoiceCompanions: Type.Optional(NativeVoiceCompanions),
  nativeVoiceOwners: Type.Optional(NativeVoiceOwners),
  /** Private native media is available on this authenticated call seat. */
  nativePrivateVoice: Type.Optional(Type.Literal(true)),
  /** Personal capability, sent only to the peer that owns this generation. */
  nativeVoice: Type.Optional(NativeVoiceCapability)
});
export type RoomSnapshot = Static<typeof RoomSnapshot>;

/** Why a peer left its voice seat (room.peer.left, room.left). */
export const PeerLeaveReason = Type.Union([
  /** It left, or its socket closed for good. */
  Type.Literal('left'),
  /** Its socket dropped and it did not come back within the reconnect lease. */
  Type.Literal('lost'),
  /** The person joined the room from another tab or device, and the call continues there. */
  Type.Literal('replaced'),
  /** Its join was refused after it had taken the seat. */
  Type.Literal('join-rejected'),
  Type.Literal('kicked'),
  Type.Literal('banned'),
  /** The room was deleted. */
  Type.Literal('deleted'),
  /** The account left the room's membership. */
  Type.Literal('left-room'),
  Type.Literal('membership-left')
]);
export type PeerLeaveReason = Static<typeof PeerLeaveReason>;

/** What changed a room's pins: a pin, an unpin, or an edit or deletion of a pinned message. */
export const PinAction = Type.Union([
  Type.Literal('pinned'),
  Type.Literal('unpinned'),
  Type.Literal('message-edited'),
  Type.Literal('message-deleted'),
  Type.Literal('refreshed')
]);
export type PinAction = Static<typeof PinAction>;

/** Room ids are opaque here: the server names its own rooms. */
const RoomRef = { roomId: Type.String() };

export const ServerEventFrames = {
  'voice.diagnostics.ready': Frame('voice.diagnostics.ready', Type.Object({ version: Type.Literal(1) })),
  ready: Frame(
    'ready',
    Type.Object({
      userId: Type.Optional(Type.String()),
      guest: Type.Optional(Type.Boolean()),
      onlineFriendIds: Type.Optional(Type.Array(Type.String()))
    })
  ),
  pong: Frame('pong', Type.Object({ at: Type.Number() })),

  // Friends and the account
  'friend.presence': Frame('friend.presence', Type.Object({ userId: Type.String(), online: Type.Boolean() })),
  'friend.request': Frame(
    'friend.request',
    Type.Object({ direction: Type.Union([Type.Literal('incoming'), Type.Literal('outgoing')]) })
  ),
  'friend.accepted': Frame('friend.accepted', Type.Object({ userId: Type.String() })),
  'friend.removed': Frame('friend.removed', Type.Object({ userId: Type.String() })),
  'friend.updated': Frame('friend.updated', Type.Object({ user: PublicUser })),
  /** The account's own hats changed (chosen, heart, or newly earned); sent to every socket of the account. */
  'account.hats.updated': Frame('account.hats.updated', HatsUpdatedEvent),
  'ring.incoming': Frame(
    'ring.incoming',
    Type.Object({
      fromUser: NotificationActor,
      room: Type.Object({ id: Type.String(), name: Type.String(), emoji: Type.String() }),
      expiresAt: Type.Number()
    })
  ),
  'call.incoming': Frame('call.incoming', CallIncoming),
  'call.state': Frame('call.state', Type.Object({ call: CallSnapshot })),
  'call.missed.updated': Frame('call.missed.updated', CallMissedUpdated),
  'notification.settings.updated': Frame(
    'notification.settings.updated',
    Type.Object({ preferences: NotificationPreferences })
  ),
  'account.login.new': Frame('account.login.new', Type.Object({ alert: LoginAlert })),
  'account.privacy.updated': Frame('account.privacy.updated', Type.Object({ privacy: AccountPrivacy })),
  'account.login.resolved': Frame(
    'account.login.resolved',
    Type.Object({
      alertId: Type.String(),
      resolution: Type.Union([Type.Literal('confirmed'), Type.Literal('denied')])
    })
  ),
  /** To platform administrators only: the open reports changed. */
  'admin.reports': Frame('admin.reports', AdminReportsEvent),

  // Direct messages
  'dm.message': Frame('dm.message', Type.Object({ message: DirectMessage })),
  'dm.message.edited': Frame('dm.message.edited', Type.Object({ message: DirectMessage })),
  'dm.conversation.deleted': Frame('dm.conversation.deleted', Type.Object({ peerId: Type.String() })),
  'dm.message.deleted': Frame(
    'dm.message.deleted',
    Type.Object({ messageId: Type.String(), peerUserId: Type.Optional(Type.String()) })
  ),
  'dm.read': Frame('dm.read', Type.Object({ userId: Type.String() })),
  /** A voice message was listened to by the person it was sent to; `peerId` is the other person of the chat. */
  'dm.voice.listened': Frame(
    'dm.voice.listened',
    Type.Object({ peerId: Type.String(), messageId: Type.String(), attachmentId: Type.String() })
  ),
  'dm.typing': Frame('dm.typing', Type.Object({ userId: Type.String(), activity: TypingActivity })),

  // Notifications the web may show outside the conversation they are about
  'notification.dm.message': Frame(
    'notification.dm.message',
    Type.Object({ dedupeKey: Type.String(), peer: NotificationActor, message: NotificationMessageBrief })
  ),
  'notification.room.message': Frame(
    'notification.room.message',
    Type.Object({
      dedupeKey: Type.String(),
      room: NotificationRoomContext,
      sender: NotificationActor,
      message: NotificationMessageBrief
    })
  ),
  'notification.friend.request': Frame(
    'notification.friend.request',
    Type.Object({ dedupeKey: Type.String(), requester: NotificationActor, requestId: Type.String() })
  ),
  'notification.friend.accepted': Frame(
    'notification.friend.accepted',
    Type.Object({
      dedupeKey: Type.String(),
      user: NotificationActor,
      context: Type.Optional(Type.Record(Type.String(), Type.Unknown()))
    })
  ),

  // Rooms: the lobby summary, the preview/detail stream and voice
  'room.summary': Frame('room.summary', Type.Object({ room: RoomRealtimeSummary })),
  'room.snapshot': Frame('room.snapshot', RoomSnapshot),
  'room.media_owners.updated': Frame(
    'room.media_owners.updated',
    Type.Object({ ...RoomRef, ...NativeVoiceOwners.properties })
  ),
  'room.companions.updated': Frame(
    'room.companions.updated',
    Type.Object({ ...RoomRef, ...NativeVoiceCompanions.properties })
  ),
  'room.native_voice.updated': Frame(
    'room.native_voice.updated',
    Type.Object({ ...RoomRef, ...NativeVoiceCapability.properties, stage: Type.Literal('off') })
  ),
  'room.updated': Frame('room.updated', Type.Object({ room: LobbyRoom })),
  'room.deleted': Frame('room.deleted', Type.Object(RoomRef)),
  'room.not_found': Frame('room.not_found', Type.Object(RoomRef)),
  'room.full': Frame('room.full', Type.Object({ ...RoomRef, maxRoomPeers: Type.Number() })),
  /** Voice refused because the whole server holds MAX_VOICE_PEERS people already. */
  'server.full': Frame('server.full', Type.Object({ ...RoomRef, maxVoicePeers: Type.Number() })),
  'room.media.grant': Frame('room.media.grant', MediaGrant),
  'room.kicked': Frame('room.kicked', Type.Object({ ...RoomRef, peerId: Type.Optional(Type.String()) })),
  'room.banned': Frame('room.banned', Type.Object({ ...RoomRef, peerId: Type.Optional(Type.String()) })),
  'room.left': Frame('room.left', Type.Object({ ...RoomRef, peerId: Type.String(), reason: PeerLeaveReason })),
  'room.peer.joined': Frame('room.peer.joined', Type.Object({ ...RoomRef, peer: PublicPeer })),
  'room.peer.left': Frame(
    'room.peer.left',
    Type.Object({ ...RoomRef, peerId: Type.String(), reason: PeerLeaveReason })
  ),
  'room.peer.updated': Frame('room.peer.updated', Type.Object({ ...RoomRef, peer: PublicPeer })),
  /** To the peer alone, when the server's verdict on its voice changes; null while nothing was heard from or by it. */
  'room.voice.quality': Frame(
    'room.voice.quality',
    Type.Object({ ...RoomRef, peerId: Type.String(), level: Nullable(NetworkLevel), cause: Nullable(VoiceCause) })
  ),
  'meet.chat.message': Frame(
    'meet.chat.message',
    Type.Object({ id: Type.String(), authorId: PeerId, displayName: Type.String(), text: Type.String() })
  ),
  'room.chat.message': Frame('room.chat.message', Type.Object({ ...RoomRef, message: RoomMessage })),
  'room.chat.edited': Frame('room.chat.edited', Type.Object({ ...RoomRef, message: RoomMessage })),
  'room.chat.deleted': Frame('room.chat.deleted', Type.Object({ ...RoomRef, messageId: Type.String() })),
  'room.chat.typing': Frame(
    'room.chat.typing',
    Type.Object({ ...RoomRef, typist: RoomTypist, activity: TypingActivity })
  ),
  'room.pins': Frame(
    'room.pins',
    Type.Object({
      ...RoomRef,
      action: PinAction,
      messageId: Type.String(),
      pins: Type.Array(PinnedMessage),
      count: Type.Number()
    })
  ),
  'reaction.updated': Frame(
    'reaction.updated',
    Type.Object({
      conversation: ConversationRef,
      roomId: Type.Optional(Type.String()),
      messageId: Type.String(),
      summary: ReactionSummary
    })
  )
};
type ServerEventFrames = typeof ServerEventFrames;

export type ServerEventType = keyof ServerEventFrames;
export type ServerEvents = { [Type in ServerEventType]: Static<ServerEventFrames[Type]>['payload'] };
/** The event of one type. */
export type ServerEventOf<Type extends ServerEventType> = { id?: string; type: Type; payload: ServerEvents[Type] };
export type ServerEvent = { [Type in ServerEventType]: ServerEventOf<Type> }[ServerEventType];

/**
 * A refused command or an unusable frame; `id` echoes the command's. The API
 * sends only ERROR_CODES, but the wire takes any code: a server deployed after
 * a tab loaded may send one that tab does not know, and the refusal must still
 * reach it (the web narrows the code with isErrorCode).
 */
export const ServerErrorFrame = Type.Object({
  id: Type.Optional(Type.String()),
  type: Type.Literal('error'),
  error: Type.Object({ code: Type.String(), message: Type.String() })
});
export type ServerErrorFrame = Static<typeof ServerErrorFrame>;

/** Any frame the server sends. */
export type ServerFrame = ServerEvent | ServerErrorFrame;
