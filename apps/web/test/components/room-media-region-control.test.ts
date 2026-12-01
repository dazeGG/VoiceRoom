import { screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import RoomMediaRegionControl from '@/features/room/components/RoomMediaRegionControl.vue';
import { state } from '@voiceroom/call/engine/core/room-runtime.store';
import { showToast } from '@voiceroom/call/engine/ui/toast';
import { stubFetch } from '../fixtures/fetch';
import { stubOverlayDom } from '../helpers/overlay-dom';
import { renderWithApp } from '../helpers/render';

stubOverlayDom();
vi.mock('@voiceroom/call/engine/ui/toast', () => ({ showToast: vi.fn() }));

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
    { region: 'spb' as const, stunUrl: 'stun:203.0.113.10:3478' },
    { region: 'moscow' as const, stunUrl: 'stun:198.51.100.8:3478' }
  ]
};

const spbTrigger = () => screen.findByRole('combobox', { name: 'Медиасервер комнаты: Санкт-Петербург' });

afterEach(() => {
  vi.useRealTimers();
  Object.assign(state, {
    roomId: '',
    joined: false,
    peerId: '',
    sessionToken: '',
    roomMediaRegion: null,
    roomMediaRevision: null
  });
});

test('a joined participant sees the current region and the switching state until the API confirms the choice', async () => {
  Object.assign(state, { roomId, joined: true, peerId: 'peer-123', sessionToken: 'session-token' });
  const patch = Promise.withResolvers<void>();
  const { calls, fetchMock } = stubFetch({
    [`GET ${path}`]: { body: { ...settings, probes: [] } },
    [`PATCH ${path}`]: (init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get('x-vr-peer-id')).toBe('peer-123');
      expect(headers.get('x-vr-session-token')).toBe('session-token');
      return { body: { ...settings, region: 'moscow', revision: 1 } };
    }
  });
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'PATCH') await patch.promise;
    return fetchMock(input, init);
  });
  await renderWithApp(RoomMediaRegionControl, { props: { roomId } });

  const trigger = await spbTrigger();
  expect(within(trigger).getByText('Санкт-Петербург')).toBeTruthy();
  await userEvent.click(trigger);
  expect(
    screen.getByRole('listbox', {
      name: 'Медиасервер комнаты',
      description: 'Голос и трансляции ненадолго переподключатся у всех участников.'
    })
  ).toBeTruthy();
  expect(screen.getByRole('option', { name: 'Санкт-Петербург', selected: true })).toBeTruthy();
  await userEvent.click(screen.getByRole('option', { name: 'Москва' }));

  expect(await within(trigger).findByText('Переключаем…')).toBeTruthy();
  expect(trigger.getAttribute('aria-busy')).toBe('true');
  expect(trigger.getAttribute('aria-label')).toBe('Медиасервер комнаты: Санкт-Петербург');
  patch.resolve();

  const switched = await screen.findByRole('combobox', { name: 'Медиасервер комнаты: Москва' });
  expect(within(switched).getByText('Москва')).toBeTruthy();
  expect(switched.hasAttribute('aria-busy')).toBe(false);
  expect(calls).toContainEqual({ method: 'PATCH', url: path, body: { region: 'moscow', revision: 0 } });
  expect(state.joined).toBe(true);
});

test('a room visitor without permission can see the media server but cannot switch it', async () => {
  state.roomId = roomId;
  const { calls } = stubFetch({ [`GET ${path}`]: { body: { ...settings, canSwitch: false, probes: [] } } });
  await renderWithApp(RoomMediaRegionControl, { props: { roomId } });

  const trigger = await spbTrigger();
  trigger.focus();
  await userEvent.keyboard('{ArrowDown}');
  expect(screen.getByRole('listbox', { description: 'Сервер комнаты выбирает её владелец.' })).toBeTruthy();
  for (const option of screen.getAllByRole('option')) expect(option.getAttribute('aria-disabled')).toBe('true');
  await userEvent.click(screen.getByRole('option', { name: 'Москва' }));
  expect(calls.filter(({ method }) => method === 'PATCH')).toEqual([]);
  await userEvent.keyboard('{Escape}');
  expect(screen.queryByRole('listbox')).toBeNull();
});

test('the list names the servers without measuring latency', async () => {
  state.roomId = roomId;
  stubFetch({ [`GET ${path}`]: { body: settings } });
  await renderWithApp(RoomMediaRegionControl, { props: { roomId } });

  await userEvent.click(await spbTrigger());
  expect(screen.getByRole('option', { name: 'Санкт-Петербург', selected: true })).toBeTruthy();
  expect(screen.getByRole('option', { name: 'Москва' })).toBeTruthy();
  expect(screen.queryByText('Замеряем…')).toBeNull();
  expect(screen.queryByRole('status', { hidden: true })).toBeNull();
});

test('a cooldown response shows the localized error and keeps the previously selected region', async () => {
  state.roomId = roomId;
  stubFetch({
    [`GET ${path}`]: { body: { ...settings, probes: [] } },
    [`PATCH ${path}`]: {
      status: 429,
      body: { ok: false, error: 'Too many attempts', code: 'room_media_switch_cooldown' }
    }
  });
  await renderWithApp(RoomMediaRegionControl, { props: { roomId } });

  await userEvent.click(await spbTrigger());
  await userEvent.click(screen.getByRole('option', { name: 'Москва' }));
  await waitFor(() =>
    expect(showToast).toHaveBeenCalledWith('Слишком много переключений медиасервера. Попробуйте позже.')
  );
  expect(within(await spbTrigger()).getByText('Санкт-Петербург')).toBeTruthy();
});

test('a single server keeps the selector off the room topbar', async () => {
  state.roomId = roomId;
  stubFetch({ [`GET ${path}`]: { body: { ...settings, regions: ['spb'], canSwitch: false, probes: [] } } });
  await renderWithApp(RoomMediaRegionControl, { props: { roomId } });

  await waitFor(() => expect(state.roomMediaRegion).toBe('spb'));
  expect(screen.queryByRole('combobox', { name: /Медиасервер комнаты/ })).toBeNull();
});
