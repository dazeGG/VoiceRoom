import { createHash } from 'node:crypto';
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isArray, isRecord } from '@voiceroom/shared/guards';
import type { PresenceRoom, RoomPresence } from './room-presence.ts';

type Snapshot = {
  id: string;
  kind: string;
  region: string;
  revision: number;
  since: number;
  seats: [string, number][];
};

export interface PendingClocks {
  since: number;
  region: string;
  revision: number;
  until: number;
  seats: Map<string, number>;
}

function key(room: string, peer: string, account: string, token: string) {
  return createHash('sha256')
    .update(JSON.stringify([room, peer, account, token]))
    .digest('hex');
}

// Only display times cross the process boundary. Authorization, roster and
// attendance are rebuilt by the regular join path, never from this file.
export function saveClocks(dir: string, rooms: Iterable<PresenceRoom, unknown, unknown>, now = Date.now()) {
  const snapshots: Snapshot[] = [];
  for (const room of rooms) {
    if (
      (room.kind !== 'main' && room.kind !== 'widget') ||
      !room.voiceActiveSince ||
      !room.mediaRegion ||
      room.mediaRevision === undefined
    )
      continue;
    const seats: Snapshot['seats'] = [];
    for (const peer of room.peers.values()) {
      if (!peer.closed && peer.sessionToken && peer.joinedAt && peer.transport?.connection) {
        seats.push([
          key(room.id, peer.id, peer.accountUserId || '', peer.sessionToken),
          peer.displayJoinedAt ?? peer.joinedAt
        ]);
      }
    }
    if (seats.length)
      snapshots.push({
        id: room.id,
        kind: room.kind,
        region: room.mediaRegion,
        revision: room.mediaRevision,
        since: room.voiceActiveSince,
        seats
      });
  }
  const path = join(dir, '.call-clocks-v1');
  writeFileSync(path + '.tmp', JSON.stringify({ at: now, snapshots }), { mode: 0o600 });
  renameSync(path + '.tmp', path);
}

function isSnapshot(value: unknown): value is Snapshot {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.kind === 'string' &&
    typeof value.region === 'string' &&
    typeof value.revision === 'number' &&
    typeof value.since === 'number' &&
    isArray(value.seats) &&
    value.seats.every(
      (seat: unknown) =>
        isArray(seat) && seat.length === 2 && typeof seat[0] === 'string' && typeof seat[1] === 'number'
    )
  );
}

export async function restoreClocks(
  dir: string,
  presence: Pick<RoomPresence, 'room' | 'queueOccupancy'>,
  lookup: (id: string) => Promise<Pick<PresenceRoom, 'kind' | 'mediaRegion' | 'mediaRevision'> | null>,
  now = Date.now()
) {
  const path = join(dir, '.call-clocks-v1');
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
    unlinkSync(path);
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return [];
    throw error;
  }
  const data: unknown = JSON.parse(raw);
  if (!isRecord(data) || typeof data.at !== 'number' || !isArray(data.snapshots)) return [];
  const { at, snapshots } = data;
  const ids: string[] = [];
  if (!Number.isSafeInteger(at) || at > now || now - at > 120_000) return ids;
  for (const saved of snapshots.filter(isSnapshot)) {
    if (
      !Number.isSafeInteger(saved.since) ||
      saved.since <= 0 ||
      saved.since > at ||
      !['main', 'widget'].includes(saved.kind)
    )
      continue;
    const stored = await lookup(saved.id);
    if (
      !stored ||
      stored.kind !== saved.kind ||
      stored.mediaRegion !== saved.region ||
      stored.mediaRevision !== saved.revision
    )
      continue;
    const seats = new Map(saved.seats.filter(([, time]) => Number.isSafeInteger(time) && time > 0 && time <= at));
    if (!seats.size) continue;
    const room = presence.room(saved.id);
    const pending = { since: saved.since, region: saved.region, revision: saved.revision, seats, until: now + 60_000 };
    room.pendingClocks = pending;
    ids.push(saved.id);
    setTimeout(() => {
      if (room.pendingClocks !== pending) return;
      delete room.pendingClocks;
      // queueOccupancy already schedules retries on failed writes.
      if (!room.peers.size) void presence.queueOccupancy(saved.id).catch(() => {});
    }, 60_000).unref();
  }
  return ids;
}

export function resumeClock(
  room: PresenceRoom | undefined,
  peer: string,
  account: string,
  token: string,
  now = Date.now()
) {
  const pending = room?.pendingClocks;
  if (!room || !pending) return;
  if (pending.until <= now || pending.region !== room.mediaRegion || pending.revision !== room.mediaRevision) {
    delete room.pendingClocks;
    return;
  }
  const hash = key(room.id, peer, account, token);
  const joined = pending.seats.get(hash);
  if (!joined) return;
  pending.seats.delete(hash);
  if (!pending.seats.size) delete room.pendingClocks;
  room.voiceActiveSince = pending.since;
  return joined;
}
