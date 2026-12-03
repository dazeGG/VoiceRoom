import type { NativeVoiceOwners } from '@voiceroom/shared/contracts/realtime';
import { isLiveKitOnlyIdentity } from '@voiceroom/shared/validation';

// Only the authenticated application roster may map an SFU-only identity.
// The reverse lookup also suppresses late events from a previous canonical owner.
let roomId = '';
let mediaRevision = -1;
let revision = -1;
let peers = new Map<string, string>();
let owners = new Map<string, string>();
type Companion = NonNullable<NativeVoiceOwners['owners'][number]['media']>;
let media = new Map<string, Companion>();

export function resetMediaOwners(): void {
  roomId = '';
  mediaRevision = -1;
  revision = -1;
  peers.clear();
  owners.clear();
  media.clear();
}

export function advanceMediaOwnersRoom(room: string, assignment: number): void {
  if (room === roomId && assignment <= mediaRevision) return;
  resetMediaOwners();
  roomId = room;
  mediaRevision = assignment;
}

export function applyMediaOwners(room: string, snapshot: NativeVoiceOwners): boolean {
  if (
    room === roomId &&
    (snapshot.mediaRevision < mediaRevision ||
      (snapshot.mediaRevision === mediaRevision && snapshot.revision <= revision))
  )
    return false;
  const nextPeers = new Map<string, string>();
  const nextOwners = new Map<string, string>();
  const nextMedia = new Map<string, Companion>();
  for (const { identity, peerId, media: companion } of snapshot.owners) {
    if (!identity.startsWith(peerId + '#owner.') || nextPeers.has(identity) || nextOwners.has(peerId)) return false;
    nextPeers.set(identity, peerId);
    nextOwners.set(peerId, identity);
    if (companion) {
      if (!companion.identity.startsWith(peerId + '#media.') || nextPeers.has(companion.identity)) return false;
      nextPeers.set(companion.identity, peerId);
      nextMedia.set(peerId, companion);
    }
  }
  peers = nextPeers;
  owners = nextOwners;
  media = nextMedia;
  roomId = room;
  mediaRevision = snapshot.mediaRevision;
  revision = snapshot.revision;
  return true;
}

export function mediaParticipantPeerId(identity: string): string | undefined {
  if (isLiveKitOnlyIdentity(identity)) return peers.get(identity);
  return owners.has(identity) ? undefined : identity;
}

export function mediaPeerId(identity: string, source = 'microphone'): string | undefined {
  const peerId = mediaParticipantPeerId(identity);
  if (!peerId || !owners.has(peerId)) return peerId;
  if (source === 'microphone') return identity === owners.get(peerId) ? peerId : undefined;
  const companion = media.get(peerId);
  return companion?.identity === identity && companion.sources.some((allowed) => allowed === source)
    ? peerId
    : undefined;
}

export function mediaOwnerIdentity(peerId: string): string {
  return owners.get(peerId) ?? peerId;
}

export function mediaCompanionIdentity(peerId: string): string | undefined {
  return media.get(peerId)?.identity;
}
