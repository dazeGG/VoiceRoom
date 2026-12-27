import { fireEvent, render, screen } from '@testing-library/vue';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import { expect, test, vi } from 'vitest';
import { state } from '@voiceroom/call/engine/core/room-runtime.store';
import { createInitialRoomState } from '@voiceroom/call/engine/model/room-state';
import { useParticipantsUiStore } from '@voiceroom/call/engine/core/participants-ui.store';
import { useScreenUiStore } from '@voiceroom/call/engine/core/screen-ui.store';
import { isCameraOffscreen } from '@voiceroom/call/engine/services/livekit/camera-presentation';
import StageTiles from '@/features/room/components/StageTiles.vue';
import { participant } from '../fixtures/participant';
import { FakeStream, logVideos, parkedVideos, removeSourceLog } from '../fixtures/camera';
import { instanceOf } from '../helpers/assert';

test('streams lead the grid, mine first, then my tile and the others, also in the spotlight carousel', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      disconnect(): void {}
    }
  );
  Object.assign(state, createInitialRoomState());
  state.peers.set('late', participant({ id: 'late', name: 'Борис', joinedAt: 2 }));
  state.self = participant({ id: 'me', name: 'Анна', isLocal: true, joinedAt: 3, screen: true });
  state.peers.set('early', participant({ id: 'early', name: 'Вера', joinedAt: 1, screen: true }));
  const { container } = render(StageTiles, { global: { plugins: [createPinia()] } });
  const tileOrder = (selector: string) =>
    [...container.querySelectorAll(`${selector} > [data-peer-id]`)].map((tile) => [
      tile.getAttribute('data-peer-id'),
      tile.classList.contains('stream-tile') ? 'stream' : 'participant'
    ]);

  expect(tileOrder('#tileGrid')).toEqual([
    ['me', 'stream'],
    ['early', 'stream'],
    ['me', 'participant'],
    ['early', 'participant'],
    ['late', 'participant']
  ]);

  await fireEvent.click(screen.getByRole('button', { name: /^Борис\./ }));

  expect(tileOrder('.participant-focus__stage')).toEqual([['late', 'participant']]);
  expect(tileOrder('.participant-carousel__strip')).toEqual([
    ['me', 'stream'],
    ['early', 'stream'],
    ['me', 'participant'],
    ['early', 'participant']
  ]);
});

test('a camera keeps its very video through the grid, the spotlight, the carousel and back', async () => {
  const log = logVideos();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      disconnect(): void {}
    }
  );
  // The last video watched for being scrolled out of sight.
  const watched: Element[] = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe(element: Element): void {
        watched.push(element);
      }
      disconnect(): void {}
    }
  );
  vi.stubGlobal('MediaStream', FakeStream);
  try {
    const mine = new MediaStream();
    const theirs = new MediaStream();
    Object.assign(state, createInitialRoomState());
    state.self = participant({ id: 'me', name: 'Анна', isLocal: true, camera: true, cameraStream: mine });
    state.peers.set('them', participant({ id: 'them', name: 'Борис', camera: true, cameraStream: theirs }));
    const pinia = createPinia();
    setActivePinia(pinia);
    const { container } = render(StageTiles, { global: { plugins: [pinia] } });
    await nextTick();
    const videoOf = (id: string) =>
      instanceOf(container.querySelector(`[data-peer-id="${id}"] > video`), HTMLVideoElement, `camera of ${id}`);
    const myVideo = videoOf('me');
    const theirVideo = videoOf('them');
    for (const video of [myVideo, theirVideo]) {
      await fireEvent(video, new Event('playing'));
      await vi.waitFor(() => expect(video.style.opacity).toBe(''));
    }

    const participants = useParticipantsUiStore();
    const screens = useScreenUiStore();
    for (const [place, go] of [
      ['.participant-focus__stage', () => participants.toggleParticipantFocus('them')],
      ['.participant-carousel__strip', () => participants.toggleParticipantFocus('me')],
      [
        '.participant-carousel__strip',
        () => {
          participants.toggleParticipantFocus('me');
          screens.stageVisible = true;
        }
      ],
      [
        '#tileGrid',
        () => {
          screens.stageVisible = false;
        }
      ]
    ] as const) {
      watched.length = 0;
      go();
      await nextTick();
      expect(theirVideo.closest(place)).not.toBeNull();
      expect(videoOf('me')).toBe(myVideo);
      expect(videoOf('them')).toBe(theirVideo);
      expect(myVideo.className).toBe('participant__camera participant__camera--mirrored');
      expect(theirVideo.className).toBe('participant__camera');
      expect(theirVideo.getAttribute('data-vr-part')).toBe('participant-video');
      expect([myVideo.style.opacity, theirVideo.style.opacity]).toEqual(['', '']);
      // The new tile watches the same element; my own camera is never demanded.
      expect(watched).toEqual([theirVideo]);
      expect(isCameraOffscreen(theirs)).toBe(false);
      expect(parkedVideos()).toEqual([]);
    }
    expect(log.sources(myVideo)).toEqual([mine]);
    expect(log.sources(theirVideo)).toEqual([theirs]);
  } finally {
    removeSourceLog();
    vi.restoreAllMocks();
  }
});
