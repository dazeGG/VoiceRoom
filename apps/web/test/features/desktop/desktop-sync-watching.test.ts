// The overlay snapshot marks the participants who are watching MY screen share right now.

import { createPinia, setActivePinia } from 'pinia';
import { effectScope, nextTick } from 'vue';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { participant } from '../../fixtures/participant';

type Snapshot = { participants: { id: string; self: boolean; streaming: boolean; watching: boolean }[] };

let snapshots: Snapshot[] = [];

beforeEach(() => {
  setActivePinia(createPinia());
  snapshots = [];
  vi.stubGlobal('voiceRoomDesktopOverlay', {
    setSnapshot: async (snapshot: Snapshot) => {
      snapshots.push(snapshot);
    }
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** Fills the room, then runs the sync once; the modules are fresh, so the snapshot is never skipped as unchanged. */
async function sync(selfSharing: boolean, viewing: Record<string, string>): Promise<Snapshot['participants']> {
  vi.resetModules();
  const { state } = await import('@voiceroom/call/engine/core/room-runtime.store');
  const { syncLobbyWithDesktop } = await import('@/features/home/model/desktop-sync');
  state.self = participant({ id: 'me', isLocal: true, screen: selfSharing, viewedScreenPeerId: viewing.me ?? '' });
  for (const id of ['ann', 'bob', 'cat']) {
    state.peers.set(id, participant({ id, name: id, viewedScreenPeerId: viewing[id] ?? '' }));
  }
  const scope = effectScope();
  scope.run(() =>
    syncLobbyWithDesktop({ userId: 'u', voiceRoomId: 'room', friends: [], rooms: [], onDisconnect: () => {} })
  );
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  scope.stop();
  return snapshots.at(-1)?.participants ?? [];
}

test('only the people watching my share are marked, and never myself', async () => {
  const result = await sync(true, { ann: 'me', bob: 'cat', me: 'me' });

  expect(Object.fromEntries(result.map((entry) => [entry.id, entry.watching]))).toEqual({
    me: false,
    ann: true,
    bob: false,
    cat: false
  });
  expect(result.find((entry) => entry.id === 'me')?.streaming).toBe(true);
});

test('nobody is marked while I am not sharing', async () => {
  const result = await sync(false, { ann: 'me', bob: 'me' });

  expect(result.map((entry) => entry.watching)).toEqual([false, false, false, false]);
});
