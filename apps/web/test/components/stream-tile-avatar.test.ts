// The "Стрим" plate on a stream tile shows the streamer's own avatar, the same
// picture as their participant tile, and falls back to initials without one.

import { createPinia, setActivePinia } from 'pinia';
import { render } from '@testing-library/vue';
import { stubCanvasAndImages } from '../helpers/fake-canvas';
import { beforeEach, expect, test, vi } from 'vitest';
import StreamTile from '@/features/room/components/StreamTile.vue';
import { state } from '@voiceroom/call/engine/core/room-runtime.store';
import { createInitialRoomState } from '@voiceroom/call/engine/model/room-state';
import { createParticipant } from '@voiceroom/call/engine/room/participants';
import type { Participant } from '@voiceroom/call/engine/core/types';

beforeEach(() => {
  setActivePinia(createPinia());
  Object.assign(state, createInitialRoomState());
});

function streamer(extra: Partial<Participant> = {}): Participant {
  const person = createParticipant({ avatarColorKey: 'blue', id: 'peer-a', name: 'Комуто Херовато', screen: true });
  Object.assign(person, extra);
  return person;
}

function plateAvatar(person: Participant): Element {
  const { container } = render(StreamTile, {
    props: { participant: person, hasPreview: false, isCollapsed: false, isSubscribed: false, stream: null }
  });
  const avatar = container.querySelector('.stream-tile__plate .ui-avatar');
  if (!avatar) throw new Error('the stream plate has no avatar');
  return avatar;
}

test('the stream plate shows the uploaded avatar of the streamer', async () => {
  stubCanvasAndImages();
  const avatar = plateAvatar(streamer({ avatarUrl: '/avatars/komuto.webp' }));
  await vi.waitFor(() => expect(avatar.querySelector('img')?.getAttribute('src')).toBe('/avatars/komuto.webp'));
});

test('the stream plate puts the streamer’s hat on the avatar through the kit', () => {
  const avatar = plateAvatar(streamer({ hat: 'party' }));
  expect(avatar.querySelector('.ui-avatar-hat')?.getAttribute('data-hat')).toBe('party');
});

test('a streamer without a hat gets none', () => {
  expect(plateAvatar(streamer()).querySelector('.ui-avatar-hat')).toBeNull();
});

test('without an avatar the stream plate shows initials', () => {
  const avatar = plateAvatar(streamer());
  expect(avatar.querySelector('img')).toBeNull();
  expect((avatar.textContent ?? '').trim()).not.toBe('');
});
