// The New Year greeting in a room call: the timer of 31 December, the countdown, the scene or
// the strip at 00:00, the banner after it and the hat of the night.

import { fireEvent, render, screen } from '@testing-library/vue';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { defineComponent, h, nextTick, onBeforeUnmount, onMounted } from 'vue';
import { setRoomEmbedded } from '@voiceroom/call/engine/core/embed';
import { useScreenUiStore } from '@voiceroom/call/engine/core/screen-ui.store';
import { state as roomClientState } from '@voiceroom/call/engine/core/room-runtime.store';
import type { Participant } from '@voiceroom/call/engine/core/types';
import { createInitialRoomState } from '@voiceroom/call/engine/model/room-state';
import { setDecorMotion } from '@voiceroom/ui-kit/decor-motion';
import type { MyHats } from '@voiceroom/shared/contracts/hats';
import { useSessionStore } from '@/features/auth/session.store';
import { useGuestTryOnStore } from '@/entities/hats/guest-try-on.store';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import MidnightBanner from '@/features/room/components/MidnightBanner.vue';
import MidnightScene from '@/features/room/new-year/MidnightScene.vue';
import MidnightSky from '@/features/room/new-year/MidnightSky.vue';
import NewYearTimer from '@/features/room/new-year/NewYearTimer.vue';
import {
  GREETING_MS,
  HOLD_LIMIT_MS,
  MET_STORAGE_KEY,
  SKY_MS,
  VOLUME_STORAGE_KEY,
  useMidnightStore
} from '@/features/room/new-year/midnight.store';
import { useMobileCallUiStore } from '@/features/room/mobile-call-ui.store';
import { useRoomUiStore } from '@/features/room/room-ui.store';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import { setDesktopWindowVisible } from '@/platform/app-visibility';
import { MIDNIGHT_BANNER_MS } from '@/shared/season/midnight';
import { stubMatchMedia } from '../helpers/match-media';
import { participant } from '../fixtures/participant';
import { authUser } from '../fixtures/users';

const track = vi.hoisted(() => ({
  plays: Array<{ from: number; volume: () => number; signal: AbortSignal }>()
}));
vi.mock('@voiceroom/call/engine/media/cues', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  preloadNewYearTrack: () => {},
  playNewYearTrack: (since: () => number, volume: () => number, signal: AbortSignal) =>
    track.plays.push({ from: since(), volume, signal })
}));

const second = 1000;
const minute = 60 * second;
const MIDNIGHT = new Date(2027, 0, 1).getTime();
const GOAT_LINE = 'Впереди год Огненной Козы.';
const before = (ms: number) => new Date(MIDNIGHT - ms);
const after = (ms: number) => new Date(MIDNIGHT + ms);

let played: HTMLMediaElement[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  played = [];
  track.plays.length = 0;
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    played.push(this);
    return Promise.resolve();
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
  // The slider of the volume measures its thumb.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  );
  Object.assign(roomClientState, createInitialRoomState());
});

afterEach(() => {
  setDesktopWindowVisible(true);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  setDecorMotion(true);
  window.history.replaceState(null, '', '/');
});

function join(self: Partial<Participant> = {}): void {
  roomClientState.roomId = 'room';
  roomClientState.self = participant({
    id: 'me',
    isLocal: true,
    name: 'Алина',
    accountUserId: 'me',
    newYearAt: MIDNIGHT,
    ...self
  });
  roomClientState.joined = true;
}

function add(name: string, overrides: Partial<Participant> = {}): Participant {
  roomClientState.peers.set(name, participant({ id: name, name, newYearAt: MIDNIGHT, ...overrides }));
  // Read back: the map hands out the reactive view.
  const peer = roomClientState.peers.get(name);
  if (!peer) throw new Error('not added');
  return peer;
}

function leave(): void {
  roomClientState.joined = false;
  roomClientState.self = null;
  roomClientState.peers.clear();
}

function hatsOf(overrides: Partial<MyHats> = {}): MyHats {
  return {
    season: true,
    worn: null,
    heart: null,
    earned: [],
    progress: { antlersMinutes: 0, antlersGoalMinutes: 600 },
    ...overrides
  };
}

const Harness = defineComponent({
  props: { shown: { type: Boolean, default: true }, screenStage: HTMLElement },
  setup(props) {
    const midnight = useMidnightStore();
    let uninstall: (() => void) | undefined;
    onMounted(() => (uninstall = midnight.install(() => props.shown)));
    onBeforeUnmount(() => uninstall?.());
    return () => [
      h(NewYearTimer, { variant: 'topbar' }),
      h(MidnightBanner),
      h(MidnightSky, { screenStage: props.screenStage ?? null }),
      midnight.sceneActive ? h(MidnightScene) : null
    ];
  }
});

async function mount(options: {
  at: Date;
  guest?: boolean;
  hats?: MyHats;
  shown?: boolean;
  screenStage?: HTMLElement;
}) {
  vi.setSystemTime(options.at);
  const pinia = createPinia();
  setActivePinia(pinia);
  const session = useSessionStore();
  session.loaded = true;
  if (!options.guest) session.user = authUser({ id: 'me' });
  const myHats = useMyHatsStore();
  if (!options.guest) myHats.hats = options.hats ?? hatsOf();
  const view = render(Harness, {
    props: { shown: options.shown ?? true, ...(options.screenStage && { screenStage: options.screenStage }) },
    global: { plugins: [pinia] }
  });
  await nextTick();
  return { view, midnight: useMidnightStore(), myHats };
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const scene = () => screen.queryByRole('region', { name: 'Новогоднее поздравление' });
const announced = () => screen.queryByRole('status')?.textContent ?? '';
const button = (name: string) => screen.queryByRole('button', { name });
const goatPicture = (container: Element) => container.querySelector('.fire-goat img')?.getAttribute('src') ?? '';

test('31 December counts hours and minutes, then minutes and seconds, and hides for the last ten seconds', async () => {
  await mount({ at: new Date(2026, 11, 30, 23, 59, 59) });
  const timer = () => screen.queryByRole('timer', { name: 'До Нового года' })?.textContent ?? null;
  expect(timer()).toBeNull();
  await pass(second);
  expect(timer()).toContain('24 ч 00 мин');
  vi.setSystemTime(new Date(2026, 11, 31, 10, 18, 0));
  document.dispatchEvent(new Event('visibilitychange'));
  await nextTick();
  expect(timer()).toContain('13 ч 42 мин');
  await pass(minute);
  expect(timer()).toContain('13 ч 41 мин');
  vi.setSystemTime(before(42 * minute + 8 * second));
  document.dispatchEvent(new Event('visibilitychange'));
  await nextTick();
  expect(timer()).toContain('42:08');
  await pass(second);
  expect(timer()).toContain('42:07');
  await pass(42 * minute - 4 * second);
  expect(timer()).toContain('0:11');
  await pass(second);
  expect(timer()).toBeNull();
});

test('the last ten seconds are counted for someone in a call and the goat knocks the six out at midnight', async () => {
  join();
  const { view } = await mount({ at: before(11 * second) });
  expect(scene()).toBeNull();
  await pass(second);
  const digits = () => screen.getByRole('timer', { name: /До Нового года \d+ с/ }).textContent?.trim();
  expect(digits()).toBe('10');
  expect(screen.getByRole('img', { name: /Огненная Коза/ })).toBeTruthy();
  expect(goatPicture(view.container)).toContain('goat-2026');
  await pass(5 * second);
  expect(digits()).toBe('5');
  await pass(3 * second);
  expect(played).toEqual([]);
  await pass(567);
  expect(played).toHaveLength(1);
  expect(played[0]?.currentTime).toBeCloseTo(0, 1);
  expect(button('Закрыть отсчёт')).toBeTruthy();
});

test('someone joining late in the countdown gets the intro from the right second', async () => {
  await mount({ at: before(second) });
  join();
  await nextTick();
  await nextTick();
  expect(screen.getByRole('timer', { name: 'До Нового года 1 с' })).toBeTruthy();
  expect(played[0]?.currentTime).toBeCloseTo(0.43, 1);
});

test('nobody outside a call gets anything, and leaving cancels it all', async () => {
  await mount({ at: before(20 * second) });
  await pass(30 * second);
  expect(scene()).toBeNull();
  expect(announced()).toBe('');
});

test('leaving the call takes the countdown and the greeting away', async () => {
  join();
  await mount({ at: before(3 * second) });
  expect(scene()).toBeTruthy();
  leave();
  await nextTick();
  await nextTick();
  expect(scene()).toBeNull();
  await pass(minute);
  expect(announced()).toBe('');
});

test('the greeting stays until it is closed, folds into the banner and the banner lives ten minutes', async () => {
  join();
  add('Макс');
  add('Саша', { muted: true });
  add('Вера');
  const { midnight } = await mount({ at: before(5 * second), hats: hatsOf({ earned: ['midnight'] }) });
  await pass(5 * second);
  expect(announced()).toBe(`С Новым годом. Макс, Саша, Вера и вы встретили его вместе. ${GOAT_LINE}`);
  expect(scene()?.textContent).toContain('00:00 · 1 января');
  expect(screen.getByRole('list', { name: 'В звонке' }).textContent).toContain('Макс');
  expect(screen.getByRole('img', { name: 'Микрофон выключен' })).toBeTruthy();
  expect(screen.getByText('За то, что встретили полночь в голосе.')).toBeTruthy();
  await pass(5 * minute);
  expect(scene()).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: 'Закрыть поздравление' }));
  expect(scene()).toBeNull();
  expect(midnight.phase).toBe('banner');
  expect(screen.getByText('Шапка «Новогодняя ночь» — ваша')).toBeTruthy();
  await pass(MIDNIGHT_BANNER_MS - 1);
  expect(button('Надеть шапку')).toBeTruthy();
  await pass(1);
  expect(button('Надеть шапку')).toBeNull();
});

test('a greeting that nobody closes folds after ten minutes', async () => {
  join();
  const { midnight } = await mount({ at: before(second), hats: hatsOf({ earned: ['midnight'] }) });
  await pass(second + GREETING_MS - 1);
  expect(scene()).toBeTruthy();
  await pass(1);
  expect(scene()).toBeNull();
  expect(midnight.phase).toBe('banner');
});

test('a pointer on the card holds the greeting; the close button folds it at once', async () => {
  join();
  const { midnight } = await mount({ at: before(second), hats: hatsOf({ earned: ['midnight'] }) });
  await pass(second);
  const card = screen.getByText('Шапка «Новогодняя ночь» — ваша').closest('.midnight-card');
  if (!card) throw new Error('no card');
  await fireEvent.pointerEnter(card);
  await pass(GREETING_MS + second);
  expect(scene()).toBeTruthy();
  await fireEvent.pointerLeave(card);
  await pass(1999);
  expect(scene()).toBeTruthy();
  await pass(1);
  expect(scene()).toBeNull();
  expect(midnight.phase).toBe('banner');
  await fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
  expect(midnight.phase).toBe('idle');
});

test('a pointer resting on the card does not keep the tiles covered for good', async () => {
  join();
  const { midnight } = await mount({ at: before(second), hats: hatsOf({ earned: ['midnight'] }) });
  await pass(second);
  const card = screen.getByText('Шапка «Новогодняя ночь» — ваша').closest('.midnight-card');
  if (!card) throw new Error('no card');
  await fireEvent.pointerEnter(card);
  await pass(GREETING_MS + HOLD_LIMIT_MS - 1);
  expect(scene()).toBeTruthy();
  await pass(1);
  expect(scene()).toBeNull();
  expect(midnight.phase).toBe('banner');
});

test('over a camera the numerals and the salute fly for twenty seconds and take no part in the page', async () => {
  join();
  add('Макс', { camera: true });
  const { view, midnight } = await mount({ at: before(11 * second) });
  const sky = () => view.container.querySelector('.midnight-sky');
  expect(sky()).toBeNull();
  await pass(4 * second);
  expect(scene()).toBeNull();
  expect(sky()?.textContent).toBe('7');
  expect(sky()?.querySelector('[aria-hidden="true"]')?.textContent).toBe('7');
  await pass(7 * second);
  expect(midnight.phase).toBe('greeting');
  expect(sky()?.querySelector('.ui-fireworks')).toBeTruthy();
  // The strip has the words already.
  expect(sky()?.textContent).toBe('');
  await pass(SKY_MS - 1);
  expect(sky()).toBeTruthy();
  await pass(1);
  expect(sky()).toBeNull();
  expect(screen.getByText('С Новым годом')).toBeTruthy();
});

test('closing the strip takes the sky away, and without video there is only the scene', async () => {
  join();
  const max = add('Макс');
  const { view } = await mount({ at: before(5 * second) });
  const sky = () => view.container.querySelector('.midnight-sky');
  expect(scene()).toBeTruthy();
  expect(sky()).toBeNull();
  max.camera = true;
  await nextTick();
  expect(sky()?.textContent).toBe('5');
  await pass(6 * second);
  expect(sky()).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: 'Закрыть поздравление' }));
  expect(sky()).toBeNull();
});

test('a screen opened in full takes the sky in and gets the words of the hidden strip', async () => {
  join();
  add('Макс', { screen: true });
  const stage = document.body.appendChild(document.createElement('div'));
  const other = document.body.appendChild(document.createElement('div'));
  let full: Element | null = other;
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => full });
  onTestFinished(() => {
    Reflect.deleteProperty(document, 'fullscreenElement');
    stage.remove();
    other.remove();
  });
  const { view } = await mount({ at: before(5 * second), screenStage: stage });
  const screenUi = useScreenUiStore();
  const fullscreenChange = async (target: Element | null) => {
    full = target;
    document.dispatchEvent(new Event('fullscreenchange'));
    await nextTick();
  };

  expect(other.querySelector('.midnight-sky')).toBeNull();
  expect(view.container.querySelector('.midnight-sky')?.textContent).toBe('5');
  screenUi.stageVisible = true;
  await nextTick();
  expect(stage.textContent).toBe('5');

  await fullscreenChange(stage);
  await pass(6 * second);
  expect(stage.textContent).toBe('С Новым годом');
  await fullscreenChange(null);
  expect(stage.textContent).toBe('');
  expect(stage.querySelector('canvas')).toBeTruthy();

  await fullscreenChange(stage);
  stage.remove();
  await fullscreenChange(null);
  expect(stage.querySelector('.midnight-sky')).toBeNull();
  expect(view.container.querySelector('.midnight-sky canvas')).toBeTruthy();
});

test.each(['reduced motion', 'decor off'])(
  'over video with %s the countdown stays and the salute is skipped',
  async (setting) => {
    if (setting === 'reduced motion') stubMatchMedia(['(prefers-reduced-motion: reduce)']);
    join();
    add('Макс', { camera: true });
    const { view } = await mount({ at: before(5 * second) });
    if (setting === 'decor off') useAppearanceStore().setNewYearDecor(false);
    expect(view.container.querySelector('.midnight-sky')?.textContent).toBe('5');
    await pass(6 * second);
    expect(view.container.querySelector('.midnight-sky')).toBeNull();
    expect(screen.getByText('С Новым годом')).toBeTruthy();
  }
);

test('a short window shows only the strip in a voice call', async () => {
  stubMatchMedia(['(max-height: 660px)']);
  join();
  const { midnight } = await mount({ at: before(5 * second) });
  expect(midnight.layout).toBe('strip');
  expect(midnight.skyActive).toBe(false);
  await pass(6 * second);
  expect(midnight.skyActive).toBe(false);
});

test('putting the hat on from the keyboard lets the greeting go, without a focusout from the browser', async () => {
  join();
  const { midnight, myHats } = await mount({ at: before(second), hats: hatsOf({ earned: ['midnight'] }) });
  await pass(second);
  vi.spyOn(myHats, 'wear').mockImplementation((hat) => {
    myHats.hats = hatsOf({ earned: ['midnight'], worn: hat });
    return Promise.resolve(true);
  });
  const wear = screen.getByRole('button', { name: 'Надеть шапку' });
  wear.addEventListener('focusout', (event) => event.stopPropagation());
  wear.focus();
  await fireEvent.click(wear);
  await pass(GREETING_MS);
  expect(scene()).toBeNull();
  expect(midnight.phase).toBe('idle');
});

test('a card that goes away under the pointer stops holding the greeting', async () => {
  join();
  const { midnight, myHats } = await mount({ at: before(second), hats: hatsOf({ earned: ['midnight'] }) });
  await pass(second);
  const card = screen.getByText('Шапка «Новогодняя ночь» — ваша').closest('.midnight-card');
  if (!card) throw new Error('no card');
  await fireEvent.pointerEnter(card);
  // An embedded room offers a guest no hat, so signing out there removes the card.
  setRoomEmbedded(true);
  onTestFinished(() => setRoomEmbedded(false));
  useSessionStore().user = null;
  myHats.hats = null;
  await nextTick();
  expect(midnight.hat).toBe('none');
  expect(card.isConnected).toBe(false);
  await pass(GREETING_MS + 2 * second);
  expect(scene()).toBeNull();
});

test('closing the countdown skips the scene and leaves the banner for 00:00', async () => {
  join();
  const { midnight } = await mount({ at: before(8 * second) });
  await fireEvent.click(screen.getByRole('button', { name: 'Закрыть отсчёт' }));
  expect(scene()).toBeNull();
  await pass(3 * second);
  expect(scene()).toBeNull();
  await pass(5 * second);
  expect(scene()).toBeNull();
  expect(midnight.phase).toBe('banner');
  expect(screen.getByText('За голос в новогоднюю ночь. Придёт в течение минуты.')).toBeTruthy();
});

test('a reconnect during the greeting does not restart it', async () => {
  join();
  const { midnight } = await mount({ at: before(second) });
  await pass(3 * second);
  roomClientState.joined = false;
  roomClientState.connecting = true;
  await nextTick();
  expect(midnight.phase).toBe('greeting');
  roomClientState.joined = true;
  roomClientState.connecting = false;
  await nextTick();
  await pass(5 * second);
  expect(midnight.phase).toBe('greeting');
  expect(track.plays).toHaveLength(1);
});

test('someone who wakes at 00:20 gets the banner, not a stale countdown', async () => {
  join();
  const { midnight } = await mount({ at: before(30 * minute) });
  vi.setSystemTime(after(20 * minute));
  document.dispatchEvent(new Event('visibilitychange'));
  await nextTick();
  expect(midnight.phase).toBe('banner');
  expect(scene()).toBeNull();
});

test('a camera, a shared screen or a phone with the chat open turn the scene into one line', async () => {
  join();
  const max = add('Макс');
  const { midnight } = await mount({ at: before(5 * second) });
  expect(midnight.layout).toBe('scene');
  max.camera = true;
  await nextTick();
  expect(scene()).toBeNull();
  expect(screen.getByRole('timer', { name: 'До Нового года 5 с' })).toBeTruthy();
  expect(button('Закрыть отсчёт')).toBeTruthy();
  max.camera = false;
  max.screen = true;
  await nextTick();
  expect(midnight.layout).toBe('strip');
  max.screen = false;
  const chat = useRoomUiStore();
  chat.openChat();
  await nextTick();
  expect(midnight.layout).toBe('scene');
  useMobileCallUiStore().setMobileCallEnabled(true);
  await nextTick();
  expect(midnight.layout).toBe('strip');
  expect(midnight.skyActive).toBe(false);
  await pass(5 * second);
  expect(screen.getByText('Макс и вы встретили его вместе.')).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: 'Закрыть поздравление' }));
  expect(midnight.phase).toBe('banner');
});

test('only those whose midnight coincided are named; the others are in their own year', async () => {
  join();
  add('Макс');
  add('Саша', { newYearAt: MIDNIGHT - 2 * 60 * minute });
  add('Вера', { newYearAt: MIDNIGHT + 60 * minute });
  add('Игорь', { newYearAt: null });
  const { midnight } = await mount({ at: before(second) });
  await pass(second);
  expect(midnight.text).toBe(
    `Макс и вы встретили его вместе. Саша уже в 2027\u2060-\u2060м, Вера ещё в\u00a02026\u2060-\u2060м. ${GOAT_LINE}`
  );
  expect(midnight.people.filter((person) => person.together).map((person) => person.participant.name)).toEqual([
    'Алина',
    'Макс'
  ]);
  add('Лёша');
  await nextTick();
  expect(midnight.text).not.toContain('Лёша');
});

test.each([
  [4, 'Друг 1, Друг 2, вы и ещё 2 человека встретили его вместе.'],
  [7, 'Друг 1, Друг 2, вы и ещё 5 человек встретили его вместе.']
])('%i others are cut to two names and a count', async (count, sentence) => {
  join();
  for (let index = 1; index <= count; index += 1) add(`Друг ${index}`);
  const { midnight } = await mount({ at: before(second) });
  await pass(second);
  expect(midnight.text).toBe(`${sentence} ${GOAT_LINE}`);
});

test.each([
  ['alone', []],
  ['with nobody known', [null]],
  ['with nobody coinciding', [MIDNIGHT - 60 * minute]]
])('%s there is no «вместе» at all', async (_name, zones) => {
  join();
  zones.forEach((newYearAt, index) => add(`Друг ${index}`, { newYearAt }));
  const { midnight } = await mount({ at: before(second) });
  await pass(second);
  expect(midnight.text).toBe(GOAT_LINE);
});

test('the hat is awaited, then offered, and putting it on closes the banner', async () => {
  join();
  const { midnight, myHats } = await mount({ at: before(second) });
  await pass(second);
  expect(midnight.hat).toBe('waiting');
  expect(screen.getByRole('button', { name: 'Получаем…' }).hasAttribute('disabled')).toBe(true);
  myHats.hats = hatsOf({ earned: ['midnight'] });
  await nextTick();
  await nextTick();
  expect(midnight.hat).toBe('ready');
  const wear = vi.spyOn(myHats, 'wear').mockImplementation((hat) => {
    myHats.hats = hatsOf({ earned: ['midnight'], worn: hat });
    return Promise.resolve(true);
  });
  await pass(8 * second);
  await fireEvent.click(screen.getByRole('button', { name: 'Закрыть поздравление' }));
  await fireEvent.click(screen.getByRole('button', { name: 'Надеть шапку' }));
  await nextTick();
  expect(wear).toHaveBeenCalledWith('midnight');
  expect(midnight.phase).toBe('idle');
});

test('a hat that is already on has no button', async () => {
  join();
  await mount({ at: before(second), hats: hatsOf({ earned: ['midnight'], worn: 'midnight' }) });
  await pass(second);
  expect(screen.getByText('Шапка «Новогодняя ночь» — ваша')).toBeTruthy();
  expect(button('Надеть шапку')).toBeNull();
});

test('a hat that does not arrive in two minutes takes the card and the banner away', async () => {
  join();
  const { midnight } = await mount({ at: before(second) });
  await pass(second);
  await fireEvent.click(screen.getByRole('button', { name: 'Закрыть поздравление' }));
  await pass(2 * minute - 1);
  expect(button('Получаем…')).toBeTruthy();
  await pass(1);
  expect(button('Получаем…')).toBeNull();
  expect(midnight.phase).toBe('idle');
});

test('a hat whose event was missed is asked for again and still arrives', async () => {
  join();
  const { myHats } = await mount({ at: before(second) });
  const answer = { ok: true, hats: hatsOf({ earned: ['midnight'] }) };
  const fetched = vi.fn(() => Promise.resolve(new Response(JSON.stringify(answer))));
  vi.stubGlobal('fetch', fetched);
  await pass(second + 60 * second);
  expect(fetched).not.toHaveBeenCalled();
  expect(button('Получаем…')).toBeTruthy();
  await pass(21 * second);
  expect(fetched).toHaveBeenCalledOnce();
  expect(myHats.hats?.earned).toContain('midnight');
  expect(button('Надеть шапку')).toBeTruthy();
});

test('a greeting nobody could see behind the lobby is not remembered as met', async () => {
  join();
  const { midnight } = await mount({ at: before(minute), shown: false });
  await pass(minute + second);
  expect(midnight.phase).toBe('greeting');
  expect(localStorage.getItem(MET_STORAGE_KEY)).toBeNull();
});

test('joining later on the night brings the banner once per account, a reload included', async () => {
  join();
  const first = await mount({ at: after(3 * 60 * minute) });
  expect(first.midnight.phase).toBe('idle');
  first.myHats.hats = hatsOf({ earned: ['midnight'] });
  await nextTick();
  await nextTick();
  expect(screen.getByText('За то, что зашли в голос в новогоднюю ночь.')).toBeTruthy();
  expect(scene()).toBeNull();
  first.view.unmount();
  const again = await mount({ at: after(3 * 60 * minute + minute), hats: hatsOf({ earned: ['midnight'] }) });
  expect(again.midnight.phase).toBe('idle');
});

test('after 8:00 a hat brings no banner', async () => {
  join();
  const { midnight } = await mount({ at: after(8 * 60 * minute), hats: hatsOf({ earned: ['midnight'] }) });
  expect(midnight.phase).toBe('idle');
});

test('a reload after midnight does not replay the greeting', async () => {
  join();
  const first = await mount({ at: before(second), hats: hatsOf({ earned: ['midnight'] }) });
  await pass(2 * second);
  expect(first.midnight.phase).toBe('greeting');
  first.view.unmount();
  const again = await mount({ at: after(3 * second), hats: hatsOf({ earned: ['midnight'] }) });
  expect(again.midnight.phase).toBe('idle');
  expect(scene()).toBeNull();
});

test('a guest gets a quiet offer in the scene and then the offer in the CTA slot', async () => {
  join({ accountUserId: '' });
  const { midnight } = await mount({ at: before(second), guest: true });
  const tryOn = useGuestTryOnStore();
  const register = vi.fn();
  tryOn.setRegisterHandler(register);
  await pass(second);
  expect(screen.getByText('Шапка «Новогодняя ночь» ждёт')).toBeTruthy();
  expect(screen.getByText('Создайте аккаунт и вернитесь в звонок до 8:00.')).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: 'Создать аккаунт' }));
  expect(register).toHaveBeenCalledOnce();
  expect(tryOn.pending).toBe('midnight');
  await pass(7 * second);
  await fireEvent.click(screen.getByRole('button', { name: 'Закрыть поздравление' }));
  expect(midnight.guestOffer).toBe(true);
  expect(midnight.hat).toBe('guest');
  expect(screen.queryByText('Шапка «Новогодняя ночь» ждёт')).toBeNull();
  midnight.dismiss();
  await nextTick();
  expect(midnight.guestOffer).toBe(false);
});

test('on 1 January after 8:00 a guest sees the red hat card once per browser', async () => {
  join({ accountUserId: '' });
  const first = await mount({ at: after(9 * 60 * minute), guest: true });
  const tryOn = useGuestTryOnStore();
  expect(scene()?.textContent).toContain('1 января');
  expect(announced()).toContain(`Спасибо, что вы с нами. ${GOAT_LINE}`);
  expect(screen.getByText('Наденьте новогоднюю шапку')).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: 'Создать аккаунт' }));
  expect(tryOn.pending).toBe('santa');
  expect(played[0]?.currentTime).toBe(0);
  first.view.unmount();
  const again = await mount({ at: after(10 * 60 * minute), guest: true });
  expect(again.midnight.phase).toBe('idle');
});

test('with motion off there is no video and no snow: 2026 until midnight, then 2027', async () => {
  stubMatchMedia(['(prefers-reduced-motion: reduce)']);
  join();
  const { view } = await mount({ at: before(5 * second) });
  expect(view.container.querySelector('video')).toBeNull();
  expect(view.container.querySelector('.ui-snowfall')).toBeNull();
  expect(goatPicture(view.container)).toContain('goat-2026');
  await pass(5 * second - 1);
  expect(goatPicture(view.container)).toContain('goat-2026');
  await pass(1);
  expect(goatPicture(view.container)).toContain('goat-2027');
});

test('the app switch for animations does the same, and festive decor off keeps the greeting without snow', async () => {
  join();
  const { view } = await mount({ at: before(5 * second) });
  const appearance = useAppearanceStore();
  expect(view.container.querySelector('.ui-snowfall')).toBeTruthy();
  appearance.setNewYearDecor(false);
  await nextTick();
  expect(view.container.querySelector('.ui-snowfall')).toBeNull();
  expect(scene()).toBeTruthy();
  appearance.setDecorAnimations(false);
  await nextTick();
  await nextTick();
  expect(view.container.querySelector('video')).toBeNull();
});

test('a browser without transparent WebM gets the animated pictures', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone) AppleWebKit Safari/605.1');
  join();
  const { view } = await mount({ at: before(5 * second) });
  expect(view.container.querySelector('video')).toBeNull();
  await pass(3567);
  expect(goatPicture(view.container)).toContain('goat-intro');
  await pass(4234);
  expect(goatPicture(view.container)).toContain('goat-cheer');
  await pass(23_801);
  expect(goatPicture(view.container)).toContain('goat-rest');
  await pass(1401);
  expect(goatPicture(view.container)).toContain('goat-loop');
});

test('the dev switch puts midnight 15 s after joining', async () => {
  window.history.replaceState(null, '', '/?newyearMidnight=1');
  join();
  const { midnight } = await mount({ at: new Date(2026, 11, 25, 12, 0, 0) });
  await pass(5 * second);
  expect(midnight.phase).toBe('count');
  await pass(10 * second);
  expect(midnight.phase).toBe('greeting');
});

test('someone whose app was hidden at midnight gets the ten minutes of the banner on coming back', async () => {
  join();
  const { midnight } = await mount({ at: before(second), hats: hatsOf({ earned: ['midnight'] }) });
  setDesktopWindowVisible(true, true);
  await pass(45 * minute);
  expect(midnight.phase).toBe('banner');
  expect(localStorage.getItem(MET_STORAGE_KEY)).toBeNull();
  setDesktopWindowVisible(true);
  await pass(MIDNIGHT_BANNER_MS - 1);
  expect(button('Надеть шапку')).toBeTruthy();
  await pass(1);
  expect(midnight.phase).toBe('idle');
});

test('a banner nobody came back to is gone at 8:00', async () => {
  join();
  const { midnight } = await mount({ at: before(second), hats: hatsOf({ earned: ['midnight'] }) });
  setDesktopWindowVisible(false);
  await pass(second + 8 * 60 * minute - 1);
  expect(midnight.phase).toBe('banner');
  await pass(1);
  expect(midnight.phase).toBe('idle');
});

test('a window too low for the scene gets the one line', async () => {
  stubMatchMedia(['(max-height: 660px)']);
  join();
  const { midnight } = await mount({ at: before(5 * second) });
  expect(midnight.layout).toBe('strip');
  expect(scene()).toBeNull();
});

test('one track sounds from the countdown over midnight, and closing the greeting cuts it', async () => {
  join();
  await mount({ at: before(11 * second) });
  expect(track.plays).toHaveLength(0);
  await pass(second);
  expect(track.plays).toHaveLength(1);
  expect(track.plays[0]?.from).toBeCloseTo(-10, 1);
  await pass(11 * second);
  expect(scene()).toBeTruthy();
  expect(track.plays).toHaveLength(1);
  expect(track.plays[0]?.signal.aborted).toBe(false);
  await fireEvent.click(button('Закрыть поздравление') ?? document.body);
  expect(track.plays[0]?.signal.aborted).toBe(true);
});

test('the track goes on with the greeting, and leaving the call cuts it', async () => {
  join();
  await mount({ at: before(5 * second), hats: hatsOf({ earned: ['midnight'] }) });
  expect(track.plays[0]?.from).toBeCloseTo(-5, 1);
  await pass(45 * second);
  expect(scene()).toBeTruthy();
  expect(track.plays[0]?.signal.aborted).toBe(false);
  leave();
  await nextTick();
  expect(track.plays[0]?.signal.aborted).toBe(true);
  expect(track.plays).toHaveLength(1);
});

test('a closed countdown stays silent at midnight', async () => {
  join();
  await mount({ at: before(8 * second) });
  await fireEvent.click(button('Закрыть отсчёт') ?? document.body);
  await pass(10 * second);
  expect(track.plays).toHaveLength(1);
  expect(track.plays[0]?.signal.aborted).toBe(true);
});

const slider = () => screen.queryByRole('slider', { name: 'Громкость поздравления' });

test('the greeting has a volume of its own, which is kept, and a button that silences it and brings it back', async () => {
  localStorage.setItem(VOLUME_STORAGE_KEY, '60');
  join();
  await mount({ at: before(5 * second) });
  const loudness = () => track.plays[0]?.volume();
  expect(loudness()).toBeCloseTo(0.6);
  const thumb = slider();
  if (!thumb) throw new Error('no slider');
  await fireEvent.keyDown(thumb, { key: 'ArrowLeft', shiftKey: true });
  expect(loudness()).toBeCloseTo(0.5);
  expect(localStorage.getItem(VOLUME_STORAGE_KEY)).toBe('50');
  await fireEvent.click(screen.getByRole('button', { name: 'Выключить звук поздравления' }));
  expect(loudness()).toBe(0);
  await fireEvent.click(screen.getByRole('button', { name: 'Включить звук поздравления' }));
  expect(loudness()).toBeCloseTo(0.5);
});

test('the volume of the greeting is offered only while there is something to hear', async () => {
  join();
  await mount({ at: before(11 * second) });
  expect(slider()).toBeNull();
  await pass(second);
  expect(slider()).toBeTruthy();
  roomClientState.outputMuted = true;
  await nextTick();
  expect(slider()).toBeNull();
  roomClientState.outputMuted = false;
  await nextTick();
  await pass(50 * second - 1);
  expect(slider()).toBeTruthy();
  await pass(1);
  expect(slider()).toBeNull();
  expect(scene()).toBeTruthy();
});
