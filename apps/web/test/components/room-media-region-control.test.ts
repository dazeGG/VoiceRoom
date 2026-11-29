import { screen, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import RoomMediaRegionControl from '@/features/room/components/RoomMediaRegionControl.vue';
import { state } from '@voiceroom/call/engine/core/room-runtime.store';
import { stubFetch } from '../fixtures/fetch';
import { stubOverlayDom } from '../helpers/overlay-dom';
import { renderWithApp } from '../helpers/render';

stubOverlayDom();

const roomId = 'region-room';
const path = `/api/rooms/${roomId}/media-region`;
const settings = {
  ok: true,
  roomId,
  region: 'spb' as const,
  revision: 0,
  canSwitch: true,
  regions: ['spb', 'moscow'] as const,
  probes: [
    { region: 'spb' as const, stunUrl: 'stun:203.0.113.10:7882' },
    { region: 'moscow' as const, stunUrl: 'stun:198.51.100.8:7882' }
  ]
};

afterEach(() => {
  Object.assign(state, {
    roomId: '',
    joined: false,
    peerId: '',
    sessionToken: '',
    roomMediaRegion: null,
    roomMediaRevision: null
  });
});

test('a joined participant chooses a region from the top-right menu and switches the room', async () => {
  Object.assign(state, { roomId, joined: true, peerId: 'peer-123', sessionToken: 'session-token' });
  const measureRtt = vi.fn(async () => 18);
  const { calls } = stubFetch({
    [`GET ${path}`]: { body: settings },
    [`PATCH ${path}`]: (init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get('x-vr-peer-id')).toBe('peer-123');
      expect(headers.get('x-vr-session-token')).toBe('session-token');
      return { body: { ...settings, region: 'moscow', revision: 1 } };
    }
  });
  await renderWithApp(RoomMediaRegionControl, { props: { roomId, measureRtt } });

  const trigger = await screen.findByRole('button', { name: 'Медиасервер комнаты (Санкт-Петербург)' });
  expect(measureRtt).not.toHaveBeenCalled();
  await userEvent.click(trigger);
  expect(screen.getByText('Голос и трансляции ненадолго переподключатся у всех участников.')).toBeTruthy();
  expect(await screen.findAllByText('18 мс')).toHaveLength(2);
  expect(measureRtt).toHaveBeenCalledWith('stun:198.51.100.8:7882', expect.any(AbortSignal));
  expect(calls.filter(({ method }) => method === 'PATCH')).toEqual([]);
  await userEvent.click(screen.getByRole('menuitemradio', { name: 'Москва' }));

  expect(await screen.findByRole('button', { name: 'Медиасервер комнаты (Москва)' })).toBeTruthy();
  expect(calls).toContainEqual({ method: 'PATCH', url: path, body: { region: 'moscow', revision: 0 } });
  expect(state.joined).toBe(true);
});

test('a room visitor without permission can see the media server but cannot switch it', async () => {
  state.roomId = roomId;
  stubFetch({ [`GET ${path}`]: { body: { ...settings, canSwitch: false, probes: [] } } });
  await renderWithApp(RoomMediaRegionControl, { props: { roomId } });

  await userEvent.click(await screen.findByRole('button', { name: 'Медиасервер комнаты (Санкт-Петербург)' }));
  expect(screen.getByText('Все участники используют один медиасервер.')).toBeTruthy();
  expect(screen.getByRole('menuitemradio', { name: 'Москва' }).getAttribute('aria-disabled')).toBe('true');
});

test('a single server keeps the selector off the room topbar', async () => {
  state.roomId = roomId;
  stubFetch({ [`GET ${path}`]: { body: { ...settings, regions: ['spb'], canSwitch: false, probes: [] } } });
  await renderWithApp(RoomMediaRegionControl, { props: { roomId } });

  await waitFor(() => expect(state.roomMediaRegion).toBe('spb'));
  expect(screen.queryByRole('button', { name: /Медиасервер комнаты/ })).toBeNull();
});
