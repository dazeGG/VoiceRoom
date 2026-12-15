import { render, fireEvent, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { markRaw, nextTick, reactive } from 'vue';
import { defaultWidgetConfig, type WidgetConfig, type WidgetEntry } from '@voiceroom/shared/contracts/widget';
import { state } from '@voiceroom/call/engine/core/room-runtime.store';
import { useScreenUiStore } from '@voiceroom/call/engine/core/screen-ui.store';
import { getParticipantAudioPreference, getParticipantAudioPreferenceKey } from '@voiceroom/call/engine/core/settings';
import { createInitialRoomState } from '@voiceroom/call/engine/model/room-state';
import { installCallPorts } from '@voiceroom/call/engine/ports';
import { createParticipant } from '@voiceroom/call/engine/room/participants';
import { refreshDevices, switchNoiseMode } from '@voiceroom/call/engine/ui/devices';
import type * as deviceControls from '@voiceroom/call/engine/ui/devices';
import { setLocalAppAudioSuppressed } from '@voiceroom/call/engine/services/media-playback-service';
import { bindScreenStageIdleUi } from '@voiceroom/call/engine/ui/screen-stage-controls';
import { leaveScreenView } from '@voiceroom/call/engine/ui/screen-view';
import { canCaptureScreen } from '../src/screen-capture';
import WidgetShell from '../src/WidgetShell.vue';
import { createWidgetSession, widgetSessionKey } from '../src/session';

vi.mock('@voiceroom/call/engine/ui/devices', async (importOriginal) => {
  const original = await importOriginal<typeof deviceControls>();
  return { ...original, refreshDevices: vi.fn(async () => []), switchNoiseMode: vi.fn(async () => undefined) };
});

const parentOrigin = 'https://game.test';
const nonce = 'ab'.repeat(24);
const installed: (() => void)[] = [];

class FakeStream {
  get [Symbol.toStringTag](): string {
    return 'MediaStream';
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('MediaStream', FakeStream);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  );
  Object.assign(state, createInitialRoomState(), { peerId: 'self', localConnectionQuality: 'good', joined: true });
  createParticipant({ id: 'self', name: 'Вы' });
});

afterEach(() => {
  for (const uninstall of installed.splice(0)) uninstall();
  vi.restoreAllMocks();
});

function renderShell(
  config: WidgetConfig = defaultWidgetConfig,
  joined = true,
  camera = config.camera !== false,
  site?: WidgetEntry
) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const session = createWidgetSession({ camera, setCallActive: vi.fn() });
  installed.push(installCallPorts(session.ports, pinia));
  const create = vi.fn(async () => undefined);
  const join = vi.fn(async (_code: string) => undefined);
  const meet = vi.fn(async (_roomKey: string) => undefined);
  const dispose = vi.fn();
  const entry = reactive({
    ...session.entry,
    roomId: 'roomCode',
    name: 'Guest',
    status: 'В комнате',
    joined,
    cameraAllowed: camera,
    screenAllowed: camera
  });
  const view = render(WidgetShell, {
    props: {
      bootstrap: { config, parentOrigin, nonce, ...(site ? { entry: site } : {}) }
    },
    global: {
      plugins: [pinia],
      provide: { [widgetSessionKey]: { ...session, entry, create, join, meet, dispose } }
    }
  });
  return { view, entry, create, join, meet, dispose };
}

test('the shared guest entry passes the edited name and room code into the real shell actions', async () => {
  const { view, entry, create, join } = renderShell({ ...defaultWidgetConfig, title: 'Голосовой стол Бэнга' }, false);
  expect(await screen.findByRole('heading', { name: 'Голосовой стол Бэнга' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'VoiceRoom' }).getAttribute('href')).toBe('https://voiceroom.ru/');
  await fireEvent.update(await screen.findByLabelText('Ваше имя'), 'Party guest');
  await fireEvent.click(screen.getByRole('button', { name: 'Создать комнату' }));
  expect(entry.name).toBe('Party guest');
  expect(create).toHaveBeenCalledOnce();
  await fireEvent.update(screen.getByLabelText('Код комнаты'), 'party-code');
  await fireEvent.click(screen.getByRole('button', { name: 'Войти' }));
  expect(join).toHaveBeenCalledWith('party-code');
  view.unmount();
});
test('a site that knows the room and the guest leaves nothing to type and no code to pass on', async () => {
  const roomKey = 'k'.repeat(32);
  const waiting = renderShell(defaultWidgetConfig, false, true, { roomKey, name: 'Маша' });
  expect(waiting.meet).not.toHaveBeenCalled();
  expect(waiting.entry.name).toBe('Маша');
  await fireEvent.click(await screen.findByRole('button', { name: 'Войти в звонок' }));
  expect(waiting.meet).toHaveBeenCalledExactlyOnceWith(roomKey);
  expect(waiting.join).not.toHaveBeenCalled();
  waiting.view.unmount();

  const called = renderShell(defaultWidgetConfig, false, true, { roomKey, name: 'Маша', autoJoin: true });
  expect(called.meet).toHaveBeenCalledExactlyOnceWith(roomKey);
  called.view.unmount();

  renderShell(defaultWidgetConfig, true, true, { roomKey });
  expect(await screen.findByRole('button', { name: 'Выйти' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Скопировать код комнаты' })).toBeNull();
});

test('legacy embeds can still join rooms while ignoring the old chat setting', async () => {
  const { view, dispose } = renderShell({ ...defaultWidgetConfig, chat: true });
  expect(await screen.findByRole('button', { name: 'Выйти' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Текстовый чат' })).toBeNull();
  view.unmount();
  expect(dispose).toHaveBeenCalledOnce();
});

test('the in-call dock keeps per-participant controls available from their video tile', async () => {
  const peer = createParticipant({ id: 'alex', name: 'Алекс' });
  const stream = markRaw(new MediaStream());
  peer.camera = true;
  peer.cameraStream = stream;
  renderShell();
  const participant = await screen.findByRole('button', { name: 'Звук участника Алекс' });
  const grid = screen.getByRole('list', { name: 'Участники звонка' });
  const tiles = [...grid.querySelectorAll('.participant')];
  const expectSameTiles = () => {
    expect(screen.getByRole('list', { name: 'Участники звонка' })).toBe(grid);
    const current = grid.querySelectorAll('.participant');
    expect(current).toHaveLength(tiles.length);
    tiles.forEach((tile, index) => expect(current[index]).toBe(tile));
    expect(tiles.every((tile) => tile.classList.contains('participant--grid'))).toBe(true);
  };
  expect(participant.closest('li')?.querySelector('video')?.srcObject).toBe(stream);
  await fireEvent.click(participant);
  expectSameTiles();
  await fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
  await fireEvent.keyDown(participant, { key: 'Enter' });
  expectSameTiles();
  await fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
  await fireEvent.contextMenu(participant);
  expectSameTiles();
  const slider = screen.getByRole('slider', { name: 'Громкость' });
  slider.focus();
  await userEvent.keyboard('{ArrowRight}');
  expect(slider.getAttribute('aria-valuenow')).toBe('1.05');
  const preference = getParticipantAudioPreferenceKey(peer.accountUserId, peer.id);
  expect(getParticipantAudioPreference(preference).volume).toBe(1.05);
  await userEvent.keyboard('{ArrowLeft>11/}');
  expect(slider.getAttribute('aria-valuenow')).toBe('0.5');
  expect(getParticipantAudioPreference(preference).volume).toBe(0.5);
  await fireEvent.click(screen.getByRole('button', { name: 'Отключить локально' }));
  expect(getParticipantAudioPreference(preference).volume).toBe(0);
  await fireEvent.click(screen.getByRole('button', { name: 'Включить локально' }));
  expect(getParticipantAudioPreference(preference).volume).toBeGreaterThan(0);
  await fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
  expect(screen.queryByRole('slider', { name: 'Громкость' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Выйти' })).toBeTruthy();
});

test('the dock opens a separate device menu from each group and toggles headphones', async () => {
  renderShell();
  await fireEvent.click(await screen.findByRole('button', { name: 'Выбрать микрофон' }));
  expect(screen.getByRole('combobox', { name: 'Микрофон' })).toBeTruthy();
  expect(screen.getByRole('combobox', { name: 'Шумоподавление' })).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: 'Выбрать динамик' }));
  expect(screen.getByRole('combobox', { name: 'Вывод звука' })).toBeTruthy();
  expect(screen.queryByRole('combobox', { name: 'Шумоподавление' })).toBeNull();
  await fireEvent.click(screen.getByRole('button', { name: 'Выбрать камеру' }));
  expect(screen.getByRole('combobox', { name: 'Камера' })).toBeTruthy();
  expect(refreshDevices).toHaveBeenCalledTimes(3);
  await fireEvent.click(screen.getByRole('button', { name: 'Выключить звук' }));
  expect(state.outputMuted).toBe(true);
  expect(screen.getByRole('button', { name: 'Включить звук' })).toBeTruthy();
});

test('the widget microphone settings default to Auto and can switch Off and back', async () => {
  const user = userEvent.setup();
  renderShell();
  await user.click(await screen.findByRole('button', { name: 'Выбрать микрофон' }));
  const noise = screen.getByRole('combobox', { name: 'Шумоподавление' });
  expect(noise.textContent).toContain('Авто');

  noise.focus();
  await user.keyboard('{ArrowDown}{Home}{ArrowDown}{Enter}');
  expect(noise.textContent).toContain('Выкл');
  expect(switchNoiseMode).toHaveBeenCalledOnce();

  noise.focus();
  await user.keyboard('{ArrowDown}{Home}{Enter}');
  expect(noise.textContent).toContain('Авто');
  expect(switchNoiseMode).toHaveBeenCalledTimes(2);
});

test('voice-only rooms use live quality and offer a copyable code and expansion through the parent', async () => {
  const copy = vi.fn(async () => undefined);
  vi.stubGlobal(
    'navigator',
    Object.assign(
      { clipboard: { writeText: copy } },
      {
        userAgent: navigator.userAgent,
        maxTouchPoints: navigator.maxTouchPoints
      }
    )
  );
  state.localConnectionQuality = 'poor';
  const peer = createParticipant({ id: 'alex', name: 'Алекс' });
  peer.camera = true;
  peer.cameraStream = markRaw(new MediaStream());
  const { view } = renderShell(defaultWidgetConfig, true, false);
  await fireEvent.click(await screen.findByRole('button', { name: 'Скопировать код комнаты' }));
  expect(copy).toHaveBeenCalledWith('roomCode');
  expect(screen.queryByRole('button', { name: 'Выбрать камеру' })).toBeNull();
  expect(view.container.querySelector('video')).toBeNull();
  expect(
    screen.getByRole('img', { name: 'Нестабильная связь' }).classList.contains('room-dock__connection--warning')
  ).toBe(true);
  expect(screen.queryByRole('button', { name: 'Развернуть виджет' })).toBeNull();
  window.dispatchEvent(
    new MessageEvent('message', {
      source: window.parent,
      origin: parentOrigin,
      data: { version: 1, nonce, type: 'expandState', active: false }
    })
  );
  const post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => undefined);
  await fireEvent.click(await screen.findByRole('button', { name: 'Развернуть виджет' }));
  expect(post).toHaveBeenCalledWith({ version: 1, nonce, type: 'requestExpand', active: true }, parentOrigin);
  post.mockRestore();
});

test('hats of the people in the call show on their tiles; nobody gets a try-on or a promo', () => {
  createParticipant({ id: 'ada', name: 'Ада', hat: 'antlers' });
  createParticipant({ id: 'bob', name: 'Боб' });
  const { view } = renderShell();

  const hats = [...view.container.querySelectorAll('.ui-avatar-hat')].map((hat) => hat.getAttribute('data-hat'));
  expect(hats).toEqual(['antlers']);
  expect(screen.queryByRole('button', { name: 'Примерить шапку' })).toBeNull();
});

function remoteSharer() {
  const peer = createParticipant({ id: 'alex', name: 'Алекс' });
  peer.screen = true;
  return peer;
}

test('a screen somebody starts sharing opens by itself and can be opened again after it was closed', async () => {
  renderShell();
  await screen.findByRole('button', { name: 'Выйти' });
  expect(state.viewedScreenPeerId).toBe('');
  remoteSharer();
  await vi.waitFor(() => expect(state.viewedScreenPeerId).toBe('alex'));
  expect(screen.queryByRole('button', { name: 'Смотреть экран: Алекс' })).toBeNull();
  await leaveScreenView({ keepPreview: true });
  await fireEvent.click(await screen.findByRole('button', { name: 'Смотреть экран: Алекс' }));
  await vi.waitFor(() => expect(state.viewedScreenPeerId).toBe('alex'));
});

test('the screen button appears only where the browser and the site allow sharing', async () => {
  const { entry } = renderShell();
  await screen.findByRole('button', { name: 'Выйти' });
  expect(screen.queryByRole('button', { name: 'Показать экран' })).toBeNull();
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia: vi.fn() } });
  installed.push(() => Reflect.deleteProperty(navigator, 'mediaDevices'));
  expect(canCaptureScreen(document)).toBe(true);
  Object.defineProperty(document, 'featurePolicy', { configurable: true, value: { allowsFeature: () => false } });
  installed.push(() => Reflect.deleteProperty(document, 'featurePolicy'));
  expect(canCaptureScreen(document)).toBe(false);
  Reflect.deleteProperty(document, 'featurePolicy');
  expect(entry.screenAllowed).toBe(true);
  renderShell();
  expect(await screen.findByRole('button', { name: 'Показать экран' })).toBeTruthy();
});

test('a sharer without a picture gives the space back to the tiles and does not hold up the next screen', async () => {
  const { view } = renderShell();
  await screen.findByRole('button', { name: 'Выйти' });
  remoteSharer();
  await vi.waitFor(() => expect(state.viewedScreenPeerId).toBe('alex'));
  const call = view.container.querySelector('.widget-call');
  expect(call?.classList.contains('widget-call--screen')).toBe(false);

  useScreenUiStore().activeStream = markRaw(new MediaStream());
  await vi.waitFor(() => expect(call?.classList.contains('widget-call--screen')).toBe(true));
  useScreenUiStore().activeStream = null;
  await vi.waitFor(() => expect(call?.classList.contains('widget-call--screen')).toBe(false));

  const again = createParticipant({ id: 'alex-again', name: 'Алекс' });
  again.screen = true;
  await vi.waitFor(() => expect(state.viewedScreenPeerId).toBe('alex-again'));
});

test('muting the room sound also turns the microphone off', async () => {
  const track = { enabled: true, readyState: 'live' as const };
  state.localStream = markRaw(
    Object.assign(new MediaStream(), {
      getAudioTracks: () => [track]
    })
  );
  renderShell();
  await fireEvent.click(await screen.findByRole('button', { name: 'Выключить звук' }));
  expect(state.outputMuted).toBe(true);
  expect(state.muted).toBe(true);
  expect(track.enabled).toBe(false);
  expect(screen.getByRole('button', { name: 'Включить микрофон' })).toBeTruthy();
  setLocalAppAudioSuppressed(false);
  expect(state.outputMuted).toBe(true);
  expect(track.enabled).toBe(false);
  await fireEvent.click(screen.getByRole('button', { name: 'Включить звук' }));
  expect(state.outputMuted).toBe(false);
  expect(state.muted).toBe(false);
  expect(track.enabled).toBe(true);
});

test('screen stage binds idle interaction after mounting late', async () => {
  bindScreenStageIdleUi();
  const { view } = renderShell();
  const stage = view.container.querySelector('#screenStage');
  if (!stage) throw new Error('Missing screen stage');
  useScreenUiStore().stageVisible = true;
  await fireEvent.pointerEnter(stage);
  expect(useScreenUiStore().uiActive).toBe(true);
  view.unmount();
});

test('a screen closed here stays closed through a reconnect, and the next share opens again', async () => {
  const { view } = renderShell();
  await screen.findByRole('button', { name: 'Выйти' });
  const peer = state.peers.get(remoteSharer().id);
  if (!peer) throw new Error('Missing sharer');
  peer.screenStreamId = 'first';
  await vi.waitFor(() => expect(state.viewedScreenPeerId).toBe('alex'));
  useScreenUiStore().activeStream = markRaw(new MediaStream());
  const stage = view.container.querySelector<HTMLElement>('#screenStage');
  if (!stage) throw new Error('Missing screen stage');
  await vi.waitFor(() => expect(stage.hidden).toBe(false));
  stage.focus();
  await fireEvent.keyDown(stage, { key: 'Escape' });
  expect(state.viewedScreenPeerId).toBe('');
  expect(state.screenSubscribedPeerIds.has('alex')).toBe(false);
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Смотреть экран: Алекс' }))
  );

  peer.screen = false;
  await nextTick();
  peer.screen = true;
  await nextTick();
  expect(state.viewedScreenPeerId).toBe('');
  peer.screenStreamId = 'second';
  await vi.waitFor(() => expect(state.viewedScreenPeerId).toBe('alex'));

  await fireEvent.click(stage);
  expect(state.viewedScreenPeerId).toBe('');
  expect(state.screenSubscribedPeerIds.has('alex')).toBe(false);
});

test('a screen that keeps only its sound keeps its volume button', async () => {
  const { view } = renderShell();
  await screen.findByRole('button', { name: 'Выйти' });
  const peer = state.peers.get(remoteSharer().id);
  if (!peer) throw new Error('Missing sharer');
  await vi.waitFor(() => expect(state.viewedScreenPeerId).toBe('alex'));
  const track = { readyState: 'live' };
  peer.screenStream = markRaw(
    Object.assign(new MediaStream(), {
      getAudioTracks: () => [track],
      getVideoTracks: () => [],
      getTracks: () => [track]
    })
  );
  useScreenUiStore().bumpScreenUiRevision();
  const call = view.container.querySelector('.widget-call');
  await vi.waitFor(() => expect(call?.classList.contains('widget-call--screen')).toBe(true));
  expect(view.container.querySelector<HTMLElement>('#screenViewControls')?.hidden).toBe(false);
  track.readyState = 'ended';
  useScreenUiStore().bumpScreenUiRevision();
  await vi.waitFor(() => expect(call?.classList.contains('widget-call--screen')).toBe(false));
});
