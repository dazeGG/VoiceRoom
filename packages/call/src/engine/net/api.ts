import { getCallPorts } from '../ports';
import type { CallTransport, LiveKitCredentials } from '../transport';
import { state } from '../core/room-runtime.store';
import { applyRoomMediaRegion } from '../room/lifecycle';

export type { LiveKitCredentials };

export const requestLiveKitToken: CallTransport['requestLiveKitToken'] = (input, callId) =>
  getCallPorts().transport.requestLiveKitToken(input, callId);

// How long "the room exists" holds for a join. The token request checks again
// on the server, so a room deleted in this window still ends in room_not_found.
const ROOM_CHECK_FRESH_MS = 30_000;
let lastRoomCheck: { roomId: string; at: number } | null = null;

/** Whether the room exists; on the way, remembers its name and avatar for the top bar. */
export async function checkRoomExists(roomId: string): Promise<boolean> {
  const status = await getCallPorts().transport.roomStatus(roomId);
  if (!status) {
    lastRoomCheck = null;
    return false;
  }
  rememberRoomStatus(roomId, status);
  return true;
}

export function rememberRoomStatus(
  roomId: string,
  status: NonNullable<Awaited<ReturnType<CallTransport['roomStatus']>>>,
  checkedAt = Date.now()
): void {
  state.roomName = status.name;
  state.roomAvatarUrl = status.avatarUrl ?? '';
  state.roomIsStatic = status.isStatic;
  if (status.mediaRegion !== undefined && status.mediaRevision !== undefined) {
    applyRoomMediaRegion({ roomId, region: status.mediaRegion, revision: status.mediaRevision });
  }
  lastRoomCheck = { roomId, at: checkedAt };
}

/** A join right after the room page checked the room need not ask again. */
export function roomCheckIsFresh(roomId: string): boolean {
  return lastRoomCheck?.roomId === roomId && Date.now() - lastRoomCheck.at < ROOM_CHECK_FRESH_MS;
}
