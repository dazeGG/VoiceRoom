import { callPageState } from '../core/call-page.store';
import { advanceMediaOwnersRoom } from '../core/media-owners';
import type { RoomMediaRegion } from '@voiceroom/shared/contracts/rooms';
// Shared room-updated/room-deleted dispatcher. Lifecycle frames arrive over the
// app WebSocket (room.updated/room.deleted, handleServerMessage in room.ts), and
// may reach a client on more than one logical channel, so the reaction lives
// here once instead of being duplicated in each handler.
import { t } from '@voiceroom/ui-kit/i18n';
import type { RoomLifecycleSummary } from '../core/types';
import { getCallPorts } from '../ports';
import { state } from '../core/room-runtime.store';
import { requestLiveKitReplacement } from '../recovery/room-recovery';
import { requireBrowserMedia } from '../services/native-voice-owner';
import { suspendNativeVoiceForMediaChange } from '../services/native-voice-receive';
import { showToast } from '../ui/toast';

let handledRoomDeletedId: string | null = null;

function refreshRoomHeadingSoon(): void {
  void import('./room').then((module) => module.refreshRoomHeading());
}

function showRoomNotFoundSoon(): void {
  void import('./room').then((module) => module.showRoomNotFound());
}

export function applyRoomMediaRegion(
  input: { roomId: string; region: RoomMediaRegion; revision: number },
  changed = false
): void {
  if (input.roomId !== state.roomId) return;
  const previous = state.roomMediaRevision;
  if (previous !== null && input.revision <= previous) return;

  state.roomMediaRegion = input.region;
  state.roomMediaRevision = input.revision;
  advanceMediaOwnersRoom(input.roomId, input.revision);
  if (state.joined && (previous !== null || (changed && input.revision > 0))) {
    if (requireBrowserMedia()) return;
    suspendNativeVoiceForMediaChange();
    void requestLiveKitReplacement();
  }
}

export function applyRoomUpdated(room: RoomLifecycleSummary): void {
  if (room.roomId !== state.roomId) return;
  if (room.mediaRegion !== undefined && room.mediaRevision !== undefined) {
    applyRoomMediaRegion({ roomId: room.roomId, region: room.mediaRegion, revision: room.mediaRevision }, true);
  }
  state.roomName = room.name || '';
  state.roomAvatarUrl = room.avatarUrl || '';
  state.roomIsStatic = room.isStatic === true;
  if (callPageState().screen === 'room') {
    refreshRoomHeadingSoon();
  }
}

export function applyRoomNotFound(roomId: string): void {
  if (roomId !== state.roomId) return;
  if (callPageState().screen === 'not-found') return;
  showRoomNotFoundSoon();
}

export function applyRoomDeleted(roomId: string): void {
  if (roomId !== state.roomId) return;
  // The owner initiated delete — skip the broadcast they would receive over the
  // WebSocket before navigation completes.
  if (getCallPorts().host.isDeletingRoom()) return;
  // A lifecycle frame may be delivered more than once; handle it a single time.
  if (handledRoomDeletedId === roomId) return;
  if (callPageState().screen === 'not-found') return;
  handledRoomDeletedId = roomId;
  showToast(t('Комната удалена владельцем'));
  showRoomNotFoundSoon();
}
