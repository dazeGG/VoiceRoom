// Rooms over HTTP: create, rename, delete, the public status card, the peer
// preview, the account's room list, and owner moderation of peers. The lobby
// card and the public peer are also what the realtime channel sends.

import { Type, type Static } from 'typebox';
import { HatId } from './hats.ts';
import { Failure, Nullable, Ok } from './http.ts';

/** A room failure; a missing or banned room also names the room it was about. */
export const RoomFailure = Type.Object({
  ...Failure.properties,
  roomId: Type.Optional(Type.String()),
  exists: Type.Optional(Type.Boolean())
});
export type RoomFailure = Static<typeof RoomFailure>;

export const RoomPeerAvatarParams = Type.Object({ roomId: Type.String(), peerId: Type.String() });
export const RoomPeerAvatarQuery = Type.Object({ v: Type.Optional(Type.String()) });
export const RoomPeerAvatarImage = Type.Unsafe<Uint8Array>({ type: 'string', format: 'binary' });

/** Someone in a room, as everyone else there sees them. */
export const PublicPeer = Type.Object({
  /** The account behind the peer, '' for a guest. */
  accountUserId: Type.String(),
  avatarAccent: Nullable(Type.String()),
  avatarColorKey: Type.String(),
  avatarUrl: Nullable(Type.String()),
  deafened: Type.Optional(Type.Boolean()),
  /** The hat worn in the New Year season; absent or null for none (see contracts/hats.ts). */
  hat: Type.Optional(Nullable(HatId)),
  id: Type.String(),
  joinedAt: Type.Optional(Type.Number()),
  muted: Type.Optional(Type.Boolean()),
  name: Type.Optional(Type.String()),
  /**
   * Epoch ms of 1 January 2027 00:00 in this person's time zone, sent only in the New Year season;
   * absent when unknown. Equal values mean they saw midnight together.
   */
  newYearAt: Type.Optional(Type.Integer()),
  screen: Type.Optional(Type.Boolean()),
  /** Muted by the room owner; the participant cannot lift it. */
  serverMuted: Type.Boolean(),
  screenAudio: Type.Optional(Type.Boolean()),
  screenProfileId: Type.Optional(Type.String()),
  screenStreamId: Type.Optional(Type.String()),
  viewedScreenPeerId: Type.Optional(Type.String())
});
export type PublicPeer = Static<typeof PublicPeer>;

/** How an account holds a room in its list. */
export const RoomRelationship = Type.Union([Type.Literal('owner'), Type.Literal('bookmarked'), Type.Literal('member')]);
export type RoomRelationship = Static<typeof RoomRelationship>;

export const RoomMediaRegion = Type.Enum(['spb', 'moscow']);
export type RoomMediaRegion = Static<typeof RoomMediaRegion>;

const RoomMediaRevision = Type.Integer({ minimum: 0, maximum: 2147483647 });

export const RoomMediaProbe = Type.Object({
  region: RoomMediaRegion,
  stunUrl: Type.String({ minLength: 1, maxLength: 200 })
});
export type RoomMediaProbe = Static<typeof RoomMediaProbe>;

export const RoomMediaSettings = Ok({
  roomId: Type.String(),
  region: RoomMediaRegion,
  revision: RoomMediaRevision,
  canSwitch: Type.Boolean(),
  regions: Type.Array(RoomMediaRegion),
  probes: Type.Optional(Type.Array(RoomMediaProbe))
});
export type RoomMediaSettings = Static<typeof RoomMediaSettings>;

export const UpdateRoomMediaRegionBody = Type.Object({ region: RoomMediaRegion, revision: RoomMediaRevision });
export type UpdateRoomMediaRegionBody = Static<typeof UpdateRoomMediaRegionBody>;

/** The lobby card: the rename answer, the room list and the room.updated event. */
export const LobbyRoom = Type.Object({
  avatarUrl: Nullable(Type.String()),
  createdAt: Type.Number(),
  emptySince: Type.Optional(Nullable(Type.Number())),
  isStatic: Type.Boolean(),
  lastMessageAt: Type.Optional(Nullable(Type.Number())),
  mediaRegion: Type.Optional(RoomMediaRegion),
  mediaRevision: Type.Optional(RoomMediaRevision),
  name: Type.String(),
  peers: Type.Number(),
  relationship: RoomRelationship,
  roomId: Type.String(),
  unreadCount: Type.Optional(Type.Number())
});
export type LobbyRoom = Static<typeof LobbyRoom>;

export const RoomProof = Type.Object({
  challenge: Type.Optional(Type.String()),
  nonce: Type.Optional(Type.Union([Type.Number(), Type.String()]))
});
export type RoomProof = Static<typeof RoomProof>;

export const ROOM_CREATION_BUTTONS = [
  'site_cta',
  'guest_home',
  'permanent_room_offer',
  'lobby',
  'mobile_start',
  'room_start'
] as const;
export const RoomCreationButton = Type.Enum(ROOM_CREATION_BUTTONS);
export type RoomCreationButton = Static<typeof RoomCreationButton>;

export const CreateRoomBody = Type.Object({
  isStatic: Type.Optional(Type.Union([Type.Boolean(), Type.String(), Type.Number()])),
  name: Type.Optional(Type.String()),
  /** Proof of work when the server asks for one (GET /api/pow-challenge). */
  proof: Type.Optional(Nullable(RoomProof)),
  guestId: Type.Optional(Type.Unknown()),
  button: Type.Optional(RoomCreationButton)
});
export type CreateRoomBody = Static<typeof CreateRoomBody>;

export const RoomCreated = Ok({
  avatarUrl: Type.Null(),
  createdAt: Type.Number(),
  maxRooms: Type.Number(),
  maxRoomPeers: Type.Number(),
  isStatic: Type.Boolean(),
  name: Type.String(),
  owned: Type.Boolean(),
  roomId: Type.String()
});
export type RoomCreated = Static<typeof RoomCreated>;

export const RenameRoomBody = Type.Object({ name: Type.Optional(Type.String()) });
export type RenameRoomBody = Static<typeof RenameRoomBody>;

export const RoomCard = Ok({ room: LobbyRoom });
export type RoomCard = Static<typeof RoomCard>;

export const RoomCapabilities = Type.Object({
  screenShare: Type.Boolean(),
  camera: Type.Boolean(),
  chat: Type.Union([Type.Literal('none'), Type.Literal('ephemeral'), Type.Literal('persistent')]),
  maxPeers: Type.Integer({ minimum: 1 })
});
export type RoomCapabilities = Static<typeof RoomCapabilities>;

export const MeetOwnerExchangeBody = Type.Object({ token: Type.String({ minLength: 1, maxLength: 128 }) });
export type MeetOwnerExchangeBody = Static<typeof MeetOwnerExchangeBody>;

export const MeetOwnerAuthorization = Ok({ token: Type.String() });
export type MeetOwnerAuthorization = Static<typeof MeetOwnerAuthorization>;

export const MeetRoomCreated = Ok({ roomId: Type.String(), joinUrl: Type.String() });
export type MeetRoomCreated = Static<typeof MeetRoomCreated>;

export const MeetRoomStatus = Ok({ roomId: Type.String(), capabilities: RoomCapabilities, peers: Type.Number() });
export type MeetRoomStatus = Static<typeof MeetRoomStatus>;

export const RoomStatus = Ok({
  avatarUrl: Nullable(Type.String()),
  // Optional on read for clients talking to an older server.
  capabilities: Type.Optional(RoomCapabilities),
  createdAt: Type.Number(),
  exists: Type.Literal(true),
  emptySince: Type.Optional(Nullable(Type.Number())),
  isStatic: Type.Boolean(),
  maxRoomPeers: Type.Number(),
  mediaRegion: Type.Optional(RoomMediaRegion),
  mediaRevision: Type.Optional(RoomMediaRevision),
  name: Type.String(),
  peers: Type.Number(),
  roomId: Type.String()
});
export type RoomStatus = Static<typeof RoomStatus>;

export const RoomPeers = Ok({ roomId: Type.String(), peers: Type.Array(PublicPeer) });
export type RoomPeers = Static<typeof RoomPeers>;

/** The legacy /api/state read: a peer proves its session and reads itself back. */
export const PeerStateBody = Type.Object({
  roomId: Type.Optional(Type.String()),
  peerId: Type.Optional(Type.String()),
  sessionToken: Type.Optional(Type.String())
});
export const PeerState = Ok({ peer: PublicPeer });
export type PeerState = Static<typeof PeerState>;

export const RoomList = Ok({ rooms: Type.Array(LobbyRoom) });
export type RoomList = Static<typeof RoomList>;

/** A room code as typed into "add room": any of the three names. */
export const BookmarkRoomBody = Type.Object({
  roomId: Type.Optional(Type.String()),
  code: Type.Optional(Type.String()),
  roomCode: Type.Optional(Type.String())
});
export type BookmarkRoomBody = Static<typeof BookmarkRoomBody>;

export const RoomUnbookmarked = Ok({ removed: Type.Boolean() });
export type RoomUnbookmarked = Static<typeof RoomUnbookmarked>;

export const PeerTargetBody = Type.Object({ peerId: Type.Optional(Type.String()) });
export const ServerMuteBody = Type.Object({
  peerId: Type.Optional(Type.String()),
  muted: Type.Optional(Type.Boolean())
});
export const ServerMuted = Ok({ muted: Type.Boolean() });
export type ServerMuted = Static<typeof ServerMuted>;
export const PeerBanned = Ok({ banId: Type.String() });
export type PeerBanned = Static<typeof PeerBanned>;
export const BanParams = Type.Object({ roomId: Type.String(), banId: Type.String() });

/**
 * How a peer's voice is doing: what its listeners heard of it and what it
 * heard of them, as the server judges the room (voice-quality.ts judgeVoice,
 * room.voice.quality). Only the peer itself and the admin panel see it.
 */
export const NETWORK_LEVELS = ['good', 'unstable', 'bad'] as const;
export const NetworkLevel = Type.Enum(NETWORK_LEVELS);
export type NetworkLevel = Static<typeof NetworkLevel>;

/** How hard a computer works, by the Compute Pressure API, from the least to the most. */
export const CPU_PRESSURES = ['nominal', 'fair', 'serious', 'critical'] as const;
export const CpuPressure = Type.Enum(CPU_PRESSURES);
export type CpuPressure = Static<typeof CpuPressure>;

export const ProcessingRelief = Type.Object({
  kind: Type.Enum(['noise', 'video', 'screen']),
  outcome: Type.Enum(['applied', 'failed'])
});
export type ProcessingRelief = Static<typeof ProcessingRelief>;

/** Whose side the voice trouble is on: the peer is heard badly, hears the others badly, or adds the delay. */
export const VOICE_CAUSES = ['heard_badly', 'hears_badly', 'delay'] as const;
export const VoiceCause = Type.Enum(VOICE_CAUSES);
export type VoiceCause = Static<typeof VoiceCause>;

/**
 * A stay's network level changed at `at`, the server's time of hearing it: what
 * the client judged of its own connection (room.peer.update `network`) before
 * the server judged the room. Stays recorded since keep VoiceMinute rows.
 */
export const NetworkPoint = Type.Object({ at: Type.Number(), level: NetworkLevel });
export type NetworkPoint = Static<typeof NetworkPoint>;

/** A stay keeps at most this many changes; past it, only a worse level still counts. */
export const NETWORK_POINTS_MAX = 720;
