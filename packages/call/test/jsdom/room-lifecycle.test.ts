// Room lifecycle frames (room.updated / room.not_found / room.deleted) can
// reach a client on more than one channel; each takes effect once and only
// for the room this client is in.

import { installWebCallPortsForTest } from '../../../../apps/web/test/helpers/call-ports';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, expect, test, vi } from 'vitest';
import { lobbyRoom } from '../../../../apps/web/test/fixtures/answers';
import type * as RoomRecovery from '@voiceroom/call/engine/recovery/room-recovery';

const showRoomNotFound = vi.fn();
const refreshRoomHeading = vi.fn();
const { requestLiveKitReplacement } = vi.hoisted(() => ({ requestLiveKitReplacement: vi.fn(() => null) }));
vi.mock('@voiceroom/call/engine/room/room', () => ({ showRoomNotFound, refreshRoomHeading }));
vi.mock('@voiceroom/call/engine/ui/toast', () => ({ showToast: vi.fn() }));
vi.mock('@voiceroom/call/engine/recovery/room-recovery', async (importOriginal) => ({
  ...(await importOriginal<typeof RoomRecovery>()),
  requestLiveKitReplacement
}));

async function load() {
  vi.resetModules();
  setActivePinia(createPinia());
  await installWebCallPortsForTest();
  const lifecycle = await import('@voiceroom/call/engine/room/lifecycle');
  const { state } = await import('@voiceroom/call/engine/core/room-runtime.store');
  const { useRoomSettingsStore } = await import('@/features/room/room-settings.store');
  const { usePageStore } = await import('@/stores/page.store');
  const roomSettingsUi = useRoomSettingsStore();
  const { showToast } = await import('@voiceroom/call/engine/ui/toast');
  state.roomId = 'room-a';
  usePageStore().screen = 'room';
  return { ...lifecycle, state, roomSettingsUi, page: usePageStore(), showToast: vi.mocked(showToast) };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  showRoomNotFound.mockClear();
  refreshRoomHeading.mockClear();
  requestLiveKitReplacement.mockClear();
});

test('a deleted room tells the visitor once and leaves the room screen, however often the frame arrives', async () => {
  const room = await load();
  room.applyRoomDeleted('room-a');
  room.applyRoomDeleted('room-a');
  await settle();
  expect(room.showToast).toHaveBeenCalledTimes(1);
  expect(room.showToast).toHaveBeenCalledWith('Комната удалена владельцем');
  expect(showRoomNotFound).toHaveBeenCalledTimes(1);
});

test('the owner deleting the room is not told that the owner deleted it', async () => {
  const room = await load();
  room.roomSettingsUi.deleting = true;
  room.applyRoomDeleted('room-a');
  await settle();
  expect(room.showToast).not.toHaveBeenCalled();
  expect(showRoomNotFound).not.toHaveBeenCalled();
  room.roomSettingsUi.deleting = false;
});

test('frames about another room are ignored', async () => {
  const room = await load();
  room.applyRoomDeleted('room-b');
  room.applyRoomNotFound('room-b');
  room.applyRoomUpdated(lobbyRoom({ roomId: 'room-b', name: 'Other', avatarUrl: null, isStatic: true }));
  await settle();
  expect(showRoomNotFound).not.toHaveBeenCalled();
  expect(room.state.roomName).not.toBe('Other');
});

test('a missing room shows the not-found screen unless it is already shown', async () => {
  const room = await load();
  room.applyRoomNotFound('room-a');
  await settle();
  expect(showRoomNotFound).toHaveBeenCalledTimes(1);

  room.page.screen = 'not-found';
  room.applyRoomNotFound('room-a');
  await settle();
  expect(showRoomNotFound).toHaveBeenCalledTimes(1);
});

test('a room update renames the room and refreshes the heading while the room is on screen', async () => {
  const room = await load();
  room.applyRoomUpdated(lobbyRoom({ roomId: 'room-a', name: 'Планёрка', avatarUrl: '/a.webp', isStatic: true }));
  await settle();
  expect(room.state).toMatchObject({ roomName: 'Планёрка', roomAvatarUrl: '/a.webp', roomIsStatic: true });
  expect(refreshRoomHeading).toHaveBeenCalledTimes(1);
});

test('a new media revision requests one replacement across HTTP and repeated realtime updates', async () => {
  const room = await load();
  room.state.joined = true;
  room.applyRoomMediaRegion({ roomId: 'room-a', region: 'spb', revision: 0 });
  expect(requestLiveKitReplacement).not.toHaveBeenCalled();

  const changed = lobbyRoom({ roomId: 'room-a', mediaRegion: 'moscow', mediaRevision: 1 });
  room.applyRoomUpdated(changed);
  room.applyRoomUpdated(changed);
  room.applyRoomMediaRegion({ roomId: 'room-a', region: 'moscow', revision: 1 }, true);
  room.applyRoomUpdated(lobbyRoom({ roomId: 'room-a', mediaRegion: 'spb', mediaRevision: 0 }));
  room.applyRoomUpdated(lobbyRoom({ roomId: 'room-b', mediaRegion: 'spb', mediaRevision: 2 }));

  expect(requestLiveKitReplacement).toHaveBeenCalledTimes(1);
  expect(room.state).toMatchObject({ roomMediaRegion: 'moscow', roomMediaRevision: 1, joined: true });
});
