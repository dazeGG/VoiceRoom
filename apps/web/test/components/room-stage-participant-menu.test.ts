// The New Year scene replaces the tiles, and the participant menu lives with them.

import { createPinia, setActivePinia } from 'pinia';
import { render } from '@testing-library/vue';
import { nextTick } from 'vue';
import { expect, test, vi } from 'vitest';
import RoomStage from '@/features/room/components/RoomStage.vue';
import { useMidnightStore } from '@/features/room/new-year/midnight.store';
import { useParticipantContextUiStore } from '@/features/room/participant-context-ui.store';

vi.mock('@voiceroom/call/engine/services/livekit/remote-participants', () => ({ syncRemoteCameraDemand: () => {} }));

const Stub = { template: '<div></div>' };

test('a participant menu left open does not come back after the greeting', async () => {
  const pinia = createPinia();
  setActivePinia(pinia);
  render(RoomStage, {
    global: {
      plugins: [pinia],
      stubs: { RoomChat: Stub, RoomDock: Stub, ScreenStage: Stub, StageTiles: Stub, MidnightScene: Stub }
    }
  });
  const menu = useParticipantContextUiStore();
  menu.openParticipantContextMenu('anna', 10, 10);
  await nextTick();
  expect(menu.open).toBe(true);

  const midnight = useMidnightStore();
  midnight.phase = 'count';
  await nextTick();
  expect(midnight.sceneActive).toBe(true);
  expect(menu.open).toBe(false);
  // From the chat, while the scene has no menu to show it in.
  menu.openParticipantContextMenu('anna', 10, 10);
  midnight.phase = 'idle';
  await nextTick();
  expect(menu.open).toBe(false);
});
