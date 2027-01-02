// The call on a phone: two people face to face with my picture-in-picture,
// a grid that fills the screen, focus with pinning, and controls that hide.

import { fireEvent, render, screen, within } from '@testing-library/vue';
import { createPinia, setActivePinia, type Pinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { defineComponent, h, nextTick, shallowReactive } from 'vue';
import type { Participant } from '@voiceroom/call/engine/core/types';
import { defined, instanceOf } from '../helpers/assert';
import { participant } from '../fixtures/participant';
import { FakeStream, logVideos, parkedVideos, removeSourceLog } from '../fixtures/camera';
import { authUser } from '../fixtures/users';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import { useSessionStore } from '@/features/auth/session.store';

const platform = vi.hoisted(() => ({ platformClass: 'mobile' }));
const camera = vi.hoisted(() => ({ flipCamera: vi.fn(), toggleCamera: vi.fn() }));
const reconnect = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('@/platform/desktop-boundary', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getDesktopBoundaryPolicy: () => ({ platformClass: platform.platformClass, desktopAllowed: false })
}));
vi.mock('@voiceroom/call/engine/services/camera-service', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...camera
}));
vi.mock('@voiceroom/call/engine/room/room', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  reconnectRoomVoice: reconnect
}));

const { default: MobileCallStage } = await import('@/features/room/components/MobileCallStage.vue');
const { default: StageTiles } = await import('@/features/room/components/StageTiles.vue');
const { state } = await import('@voiceroom/call/engine/core/room-runtime.store');
const { useRoomUiStore } = await import('@/features/room/room-ui.store');
const { CHROME_HIDE_DELAY_MS, PORTRAIT_PHONE_QUERY, useMobileCallUiStore } =
  await import('@/features/room/mobile-call-ui.store');
const { isCameraOffscreen } = await import('@voiceroom/call/engine/services/livekit/camera-presentation');
const { usePageStore } = await import('@/stores/page.store');

// The screen the layout asks about: upright and narrow unless a test turns it.
const portrait = { matches: true, listeners: new Set<(event: Event) => void>() };

function turnPhone(upright: boolean): void {
  portrait.matches = upright;
  for (const listener of portrait.listeners) listener(Object.assign(new Event('change'), { matches: upright }));
}

let pinia: Pinia;

function person(id: string, extra: Partial<Participant> = {}): Participant {
  return shallowReactive(
    participant({
      avatarColorKey: 'blue',
      id,
      joinedAt: Number(id.replace(/\D/g, '')) || 0,
      name: id,
      ...extra
    })
  );
}

function peer(id: string): Participant {
  return defined(state.peers.get(id), `peer ${id}`);
}

function enterRoom(peerCount: number, self: Partial<Participant> = {}): void {
  usePageStore().screen = 'room';
  state.joined = true;
  state.self = person('me', { isLocal: true, name: 'Кирилл', ...self });
  for (let index = 1; index <= peerCount; index += 1) state.peers.set(`p${index}`, person(`p${index}`));
}

// Renders the call and lets the page mark this device as a phone (it does so once mounted).
async function mount(): Promise<void> {
  render(MobileCallStage, { global: { plugins: [pinia] } });
  await nextTick();
}

function tile(id: string): HTMLElement {
  return instanceOf(document.querySelector(`.mobile-call-tile[data-peer-id="${id}"]`), HTMLElement, `tile ${id}`);
}

function variantOf(id: string): string | undefined {
  return [...tile(id).classList]
    .find((name) => /^mobile-call-tile--(grid|focus|strip|pip|bleed)$/.test(name))
    ?.split('--')[1];
}

// The tile is a picture with one button over it; that button takes the tap.
async function tap(id: string): Promise<void> {
  await fireEvent.click(defined(tile(id).querySelector('.mobile-call-tile__hit'), 'tile button'));
}

function call(): HTMLElement | null {
  const element = document.querySelector('.mobile-call');
  return element instanceof HTMLElement ? element : null;
}

function chrome(): 'visible' | 'hidden' {
  return call()?.classList.contains('mobile-call--chrome-hidden') ? 'hidden' : 'visible';
}

function pip(): HTMLElement {
  return instanceOf(document.querySelector('.mobile-call-pip'), HTMLElement, 'picture-in-picture');
}

function cornerOf(box: HTMLElement): string | undefined {
  return [...box.classList].find((name) => /^mobile-call-pip--(tl|tr|bl|br)$/.test(name))?.split('--')[1];
}

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  platform.platformClass = 'mobile';
  portrait.matches = true;
  portrait.listeners.clear();
  vi.stubGlobal('matchMedia', (media: string) => ({
    get matches() {
      return media === PORTRAIT_PHONE_QUERY && portrait.matches;
    },
    media,
    addEventListener: (_type: string, listener: (event: Event) => void) => portrait.listeners.add(listener),
    removeEventListener: (_type: string, listener: (event: Event) => void) => portrait.listeners.delete(listener)
  }));
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.stubGlobal('MediaStream', FakeStream);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  camera.flipCamera.mockReset();
  state.peers.clear();
  state.self = null;
  state.joined = false;
  state.voiceRecoveryFailed = false;
  state.viewedScreenPeerId = '';
  state.localCameraStream = null;
});

test('a desktop keeps its own room stage', async () => {
  platform.platformClass = 'desktop';
  enterRoom(1);
  await mount();
  expect(call()).toBeNull();
});

test('the phone shows the reconnect action even after the call controls hide', async () => {
  vi.useFakeTimers();
  enterRoom(2);
  await mount();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(chrome()).toBe('hidden');

  state.voiceRecoveryFailed = true;
  await nextTick();
  const stage = within(defined(call(), 'mobile call'));
  const message = stage.getByRole('status');
  expect(message.textContent).toContain('Голос отключён');
  expect(message.closest('.mobile-call__chrome')).toBeNull();
  await fireEvent.click(stage.getByRole('button', { name: 'Подключиться снова' }));
  expect(reconnect).toHaveBeenCalledOnce();
});

test('two people, a camera on: the other fills the screen and my own picture floats in a corner', async () => {
  enterRoom(1, { camera: true });
  await mount();
  expect(variantOf('p1')).toBe('bleed');
  expect(variantOf('me')).toBe('pip');
  expect(cornerOf(pip())).toBe('br');
  // No grid or focus to switch to with two people.
  expect(screen.queryByRole('button', { name: 'Фокус на говорящем' })).toBeNull();
});

test('two people with no camera sit in two 16:9 tiles; a camera turns it into a face-to-face call', async () => {
  enterRoom(1);
  await mount();
  expect(document.querySelector('.mobile-call-grid')?.classList.contains('mobile-call-grid--voice-only')).toBe(true);
  expect(variantOf('p1')).toBe('grid');
  expect(variantOf('me')).toBe('grid');
  expect(document.querySelector('.mobile-call-pip')).toBeNull();

  // Their camera, not a screen share, makes it a video call.
  peer('p1').screen = true;
  await vi.waitFor(() => expect(variantOf('p1')).toBe('grid'));
  peer('p1').camera = true;
  await vi.waitFor(() => expect(variantOf('p1')).toBe('bleed'));
  expect(variantOf('me')).toBe('pip');

  peer('p1').camera = false;
  await vi.waitFor(() => expect(variantOf('p1')).toBe('grid'));

  // My own camera does it too.
  defined(state.self, 'self').camera = true;
  await vi.waitFor(() => expect(variantOf('me')).toBe('pip'));
});

test('in a grid with a camera on the tiles fill the screen; with voices only they keep 16:9', async () => {
  enterRoom(3);
  await mount();
  expect(document.querySelector('.mobile-call-grid')?.classList.contains('mobile-call-grid--voice-only')).toBe(true);
  peer('p2').camera = true;
  await vi.waitFor(() =>
    expect(document.querySelector('.mobile-call-grid')?.classList.contains('mobile-call-grid--voice-only')).toBe(false)
  );
});

test('two people: my picture grows with the camera switch, then swaps me full screen; the other swaps back', async () => {
  const stream = new MediaStream();
  enterRoom(1, { camera: true, cameraStream: stream });
  state.localCameraStream = stream;
  await mount();

  await tap('me');
  expect(pip().classList.contains('mobile-call-pip--expanded')).toBe(true);
  expect(variantOf('me')).toBe('pip');
  const flip = within(pip()).getByRole('button', { name: 'На основную камеру' });
  await fireEvent.click(flip);
  expect(camera.flipCamera).toHaveBeenCalledTimes(1);
  // Turning the camera does not swap anyone.
  expect(variantOf('me')).toBe('pip');

  await tap('me');
  expect(variantOf('me')).toBe('bleed');
  expect(variantOf('p1')).toBe('pip');
  expect(pip().classList.contains('mobile-call-pip--expanded')).toBe(false);
  // Full screen myself, the camera switch stays at hand.
  expect(screen.getByRole('button', { name: 'На основную камеру' })).toBeTruthy();
  expect(cornerOf(pip())).toBe('br');

  await tap('p1');
  expect(variantOf('p1')).toBe('bleed');
  expect(variantOf('me')).toBe('pip');
});

// A camera reports its size only once frames arrive, and a phone camera can
// change it while it starts or turns.
async function sendFrames(video: HTMLVideoElement, width: number, height: number): Promise<void> {
  Object.defineProperty(video, 'videoWidth', { configurable: true, value: width });
  Object.defineProperty(video, 'videoHeight', { configurable: true, value: height });
  await fireEvent(video, new Event('resize'));
}

function pipRatio(box = pip()): number {
  return Number(box.style.getPropertyValue('--pip-ratio'));
}

test('PiP keeps the last camera ratio through stream replacement and restart', async () => {
  enterRoom(1, { camera: true, cameraStream: new MediaStream() });
  await mount();
  const box = pip();
  const video = instanceOf(box.querySelector('video'), HTMLVideoElement, 'PiP camera');
  expect(pipRatio()).toBeCloseTo(100 / 178);
  expect(box.querySelectorAll('video')).toHaveLength(1);
  expect(video.style.objectFit).toBe('fill');

  await sendFrames(video, 1280, 720);
  expect(pipRatio()).toBeCloseTo(16 / 9);
  // Safari's fitting workaround only nudges the main video inside the frame.
  expect(video.style.width).toBe('calc(100% + 1px)');
  await vi.waitFor(() => expect(video.style.width).toBe(''));

  const self = defined(state.self, 'self');
  self.cameraStream = new MediaStream();
  await nextTick();
  expect(instanceOf(box.querySelector('video'), HTMLVideoElement, 'new PiP camera').srcObject).toBe(self.cameraStream);
  expect(pipRatio()).toBeCloseTo(16 / 9);
  self.cameraStream = null;
  await nextTick();
  expect(pipRatio()).toBeCloseTo(16 / 9);
  self.cameraStream = new MediaStream();
  await nextTick();
  expect(pipRatio()).toBeCloseTo(16 / 9);

  const restarted = instanceOf(box.querySelector('video'), HTMLVideoElement, 'restarted PiP camera');
  await sendFrames(restarted, 720, 1080);
  expect(pipRatio()).toBeCloseTo(2 / 3);
});

test('two people: a tap beside my grown picture shrinks it back instead of hiding the controls', async () => {
  enterRoom(1, { camera: true });
  await mount();
  await tap('me');
  expect(pip().classList.contains('mobile-call-pip--expanded')).toBe(true);

  await tap('p1');
  expect(pip().classList.contains('mobile-call-pip--expanded')).toBe(false);
  expect(chrome()).toBe('visible');
  // Without a camera there is nothing to turn.
  await tap('me');
  expect(screen.queryByRole('button', { name: /^На (основную|фронтальную)/ })).toBeNull();
});

test('four people fill the screen in two rows with me first', async () => {
  enterRoom(3, { camera: true });
  await mount();
  const cells = [...document.querySelectorAll<HTMLElement>('.mobile-call-grid__cell')].map((cell) => [
    instanceOf(cell.querySelector('.mobile-call-tile'), HTMLElement, 'tile').dataset.peerId,
    cell.style.gridColumn
  ]);
  // Two rows of two: each tile spans half of the six columns.
  expect(cells).toEqual([
    ['me', 'span 3'],
    ['p1', 'span 3'],
    ['p2', 'span 3'],
    ['p3', 'span 3']
  ]);
  expect(document.querySelector<HTMLElement>('.mobile-call-grid__page')?.style.gridTemplateRows).toContain(
    'repeat(2, minmax(0, 1fr))'
  );
  expect(document.querySelector('.mobile-call-grid__dots')).toBeNull();
});

test('my tile shows my name and identifies me in its accessible name', async () => {
  enterRoom(3);
  await mount();
  const self = within(tile('me'));
  expect(self.getByText('Кирилл')).toBeTruthy();
  expect(self.queryByText('вы')).toBeNull();
  expect(self.getByRole('button', { name: 'Кирилл, вы' })).toBeTruthy();
});

test('ten people page the grid, with dots to move between pages', async () => {
  enterRoom(9);
  await mount();
  expect(document.querySelectorAll('.mobile-call-grid__page')).toHaveLength(2);
  expect(screen.getAllByRole('button', { name: /^Страница/ })).toHaveLength(2);
});

test('tapping my tile pins me in focus with the camera switch; unpinning follows the speaker again', async () => {
  const stream = new MediaStream();
  enterRoom(3, { camera: true, cameraStream: stream });
  peer('p2').speaking = true;
  await mount();

  await tap('me');
  expect(variantOf('me')).toBe('focus');
  expect(screen.getByRole('button', { name: 'На основную камеру' })).toBeTruthy();

  await fireEvent.click(screen.getByRole('button', { name: 'Открепить' }));
  expect(variantOf('p2')).toBe('focus');
  expect(variantOf('me')).toBe('strip');
  expect(screen.queryByRole('button', { name: 'Открепить' })).toBeNull();

  await tap('p3');
  expect(variantOf('p3')).toBe('focus');
  expect(screen.getByRole('button', { name: 'Открепить' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'На основную камеру' })).toBeNull();

  await fireEvent.click(screen.getByRole('button', { name: 'Сетка' }));
  expect(variantOf('p3')).toBe('grid');
});

test('the controls hide after five quiet seconds, stay while the chat is open, and the timer brings them back', async () => {
  vi.useFakeTimers();
  enterRoom(3);
  await mount();

  await fireEvent.pointerDown(defined(call(), 'call'));
  await vi.advanceTimersByTimeAsync(4_999);
  expect(chrome()).toBe('visible');
  await vi.advanceTimersByTimeAsync(1);
  await nextTick();
  expect(chrome()).toBe('hidden');

  await fireEvent.click(screen.getByRole('button', { name: 'Показать управление' }));
  expect(chrome()).toBe('visible');

  useRoomUiStore().chatOpen = true;
  await fireEvent.pointerDown(defined(call(), 'call'));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(chrome()).toBe('visible');

  // A tap on someone else's tile hides them at once.
  await tap('p1');
  expect(chrome()).toBe('hidden');
  useRoomUiStore().chatOpen = false;
});

// A finger goes down and comes up on the same spot.
async function tapOn(element: Element): Promise<void> {
  await fireEvent.pointerDown(element);
  await fireEvent.click(element);
}

function part(selector: string): Element {
  return defined(document.querySelector(selector), selector);
}

test('a tap on the empty space around the tiles shows and hides the controls, like a tap on a tile', async () => {
  vi.useFakeTimers();
  enterRoom(1);
  await mount();
  for (const selector of ['.mobile-call-grid__page', '.mobile-call__content', '.mobile-call']) {
    await vi.advanceTimersByTimeAsync(CHROME_HIDE_DELAY_MS);
    expect(chrome()).toBe('hidden');
    await tapOn(part(selector));
    expect(chrome()).toBe('visible');
    await tapOn(part(selector));
    expect(chrome()).toBe('hidden');
    useMobileCallUiStore().showChrome();
    await nextTick();
  }
});

test('the empty space in focus shows the hidden controls too', async () => {
  vi.useFakeTimers();
  enterRoom(2);
  useMobileCallUiStore().toggleMobileCallView();
  await mount();
  await vi.advanceTimersByTimeAsync(CHROME_HIDE_DELAY_MS);
  await tapOn(part('.mobile-call-focus__strip'));
  expect(chrome()).toBe('visible');
});

test('buttons, the picture-in-picture and drags that end on empty space leave the controls alone', async () => {
  vi.useFakeTimers();
  enterRoom(1, { camera: true });
  await mount();
  await vi.advanceTimersByTimeAsync(CHROME_HIDE_DELAY_MS);

  await tapOn(pip());
  await tapOn(part('.mobile-call-pip .mobile-call-tile__hit'));
  expect(chrome()).toBe('hidden');

  await fireEvent.pointerDown(part('.mobile-call-pip .mobile-call-tile__hit'));
  await fireEvent.click(part('.mobile-call__content'));
  expect(chrome()).toBe('hidden');

  // The bars' own background is not empty space either.
  useMobileCallUiStore().showChrome();
  await nextTick();
  await tapOn(part('.mobile-call-topbar'));
  expect(chrome()).toBe('visible');
});

test('opening someone’s screen hands the page back to the room stage', async () => {
  enterRoom(3);
  await mount();
  expect(call()).not.toBeNull();
  state.viewedScreenPeerId = 'p1';
  await vi.waitFor(() => expect(call()).toBeNull());
});

test('the room stage returns when the lobby or another screen takes the page', async () => {
  enterRoom(3);
  await mount();
  expect(call()).not.toBeNull();
  // The lobby writes 'start' to the one page screen when it hides its embedded room.
  usePageStore().screen = 'start';
  await vi.waitFor(() => expect(call()).toBeNull());
  usePageStore().screen = 'room';
  await vi.waitFor(() => expect(call()).not.toBeNull());
});

test.each([
  { corner: 'tl', x: 66, y: 50, targetX: 10, targetY: 4 },
  { corner: 'tr', x: 265, y: 62, targetX: 202, targetY: 4 },
  { corner: 'bl', x: 54, y: 410, targetX: 10, targetY: 396 },
  { corner: 'br', x: 290, y: 452, targetX: 202, targetY: 396 }
])(
  'a landscape PiP preserves its ratio through the drag and snap to $corner',
  async ({ corner, x, y, targetX, targetY }) => {
    vi.useFakeTimers();
    enterRoom(1, { camera: true, cameraStream: new MediaStream() });
    await mount();
    const box = pip();
    const video = instanceOf(box.querySelector('video'), HTMLVideoElement, 'PiP camera');
    await sendFrames(video, 1280, 720);
    const area = instanceOf(box.parentElement, HTMLElement, 'PiP area');
    vi.spyOn(area, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 390, 500));
    const snapped = () => cornerOf(box) === corner;
    vi.spyOn(box, 'offsetLeft', 'get').mockImplementation(() => (snapped() ? targetX : 202));
    vi.spyOn(box, 'offsetTop', 'get').mockImplementation(() => (snapped() ? targetY : 396));
    vi.spyOn(box, 'offsetWidth', 'get').mockReturnValue(178);
    vi.spyOn(box, 'offsetHeight', 'get').mockReturnValue(100);
    const inverse: string[] = [];
    vi.spyOn(box, 'getBoundingClientRect').mockImplementation(() => {
      if (snapped() && box.style.transform) inverse.push(box.style.transform);
      return new DOMRect(box.offsetLeft, box.offsetTop, 178, 100);
    });

    await fireEvent.pointerDown(tile('me'), { button: 0, clientX: 250, clientY: 425, pointerId: 1 });
    await fireEvent.pointerMove(tile('me'), { clientX: x - 5, clientY: y - 5, pointerId: 1 });
    expect(box.classList.contains('mobile-call-pip--dragging')).toBe(true);
    await sendFrames(video, 720, 1080);
    expect(pipRatio()).toBeCloseTo(16 / 9);

    await fireEvent.pointerUp(tile('me'), { clientX: x, clientY: y, pointerId: 1 });
    await nextTick();
    expect(inverse).toEqual([`translate(${x - 48 - targetX}px, ${y - 29 - targetY}px)`]);
    await nextTick();
    expect(box.style.transform).toBe('');
    expect(cornerOf(box)).toBe(corner);
    expect(box.classList.contains('mobile-call-pip--dragging')).toBe(false);

    await sendFrames(video, 1080, 1080);
    await vi.advanceTimersByTimeAsync(179);
    expect(pipRatio()).toBeCloseTo(16 / 9);
    await vi.advanceTimersByTimeAsync(1);
    expect(pipRatio()).toBe(1);

    await tap('me');
    expect(box.classList.contains('mobile-call-pip--expanded')).toBe(false);
    await tap('me');
    expect(box.classList.contains('mobile-call-pip--expanded')).toBe(true);
  }
);

test('a phone turned on its side, or a tablet, keeps the room stage', async () => {
  enterRoom(3);
  await mount();
  expect(call()).not.toBeNull();
  turnPhone(false);
  await vi.waitFor(() => expect(call()).toBeNull());
  turnPhone(true);
  await vi.waitFor(() => expect(call()).not.toBeNull());
});

test('two people: a swap or a grown picture is not carried over to whoever comes next', async () => {
  enterRoom(1, { camera: true });
  await mount();
  await tap('me');
  await tap('me');
  expect(variantOf('me')).toBe('bleed');

  // The other person leaves and someone new comes in: they fill the screen.
  state.peers.delete('p1');
  state.peers.set('p2', person('p2'));
  await vi.waitFor(() => expect(variantOf('p2')).toBe('bleed'));
  expect(variantOf('me')).toBe('pip');

  // My picture grown, a third person drops by and leaves: it comes back small.
  await tap('me');
  expect(pip().classList.contains('mobile-call-pip--expanded')).toBe(true);
  state.peers.set('p3', person('p3'));
  await vi.waitFor(() => expect(document.querySelector('.mobile-call-pip')).toBeNull());
  state.peers.delete('p2');
  await vi.waitFor(() => expect(variantOf('p3')).toBe('bleed'));
  expect(pip().classList.contains('mobile-call-pip--expanded')).toBe(false);
});

test('the controls hide on their own once the call opens, and leave the tab order while hidden', async () => {
  vi.useFakeTimers();
  enterRoom(3);
  await mount();
  const dock = () => screen.queryByRole('group', { name: 'Управление звонком' });
  expect(dock()).not.toBeNull();
  const bubble = () => document.querySelector('.mobile-call__bubble');
  // jsdom has no inert property, so Vue writes the attribute (inert="false" when not inert).
  const inert = (element: Element | null) =>
    element instanceof HTMLElement &&
    (element.inert === true || /^(|true)$/.test(element.getAttribute('inert') ?? 'false'));
  expect(inert(bubble())).toBe(true);
  expect(inert(document.querySelector('.mobile-call__chrome'))).toBe(false);

  await vi.advanceTimersByTimeAsync(5_000);
  await nextTick();
  expect(chrome()).toBe('hidden');
  expect(inert(document.querySelector('.mobile-call__chrome'))).toBe(true);
  expect(inert(bubble())).toBe(false);
});

test('alone in the call, my camera can still be turned from my own tile', async () => {
  const stream = new MediaStream();
  enterRoom(0, { camera: true, cameraStream: stream });
  await mount();
  await fireEvent.click(screen.getByRole('button', { name: 'На основную камеру' }));
  expect(camera.flipCamera).toHaveBeenCalledTimes(1);
  // A tap on myself only shows or hides the controls: there is no one to focus between.
  await tap('me');
  expect(chrome()).toBe('hidden');
  expect(variantOf('me')).toBe('grid');
});

test('the room name shares the invite link through the phone for a signed-in user', async () => {
  const share = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { share });
  enterRoom(3);
  useSessionStore(pinia).user = authUser();
  state.roomId = 'wedding';
  state.roomName = 'Свадьба';
  await mount();
  await fireEvent.click(screen.getByRole('button', { name: 'Пригласить в «Свадьба»' }));
  expect(share).toHaveBeenCalledWith({ title: 'Свадьба', url: `${location.origin}/r/wedding` });
});

test('an offscreen page releases camera demand while preserving its video, and the focus tile stays live', async () => {
  vi.useFakeTimers();
  const presentations = new Map<Element, (intersecting: boolean) => void>();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      private video: Element | undefined;

      constructor(private callback: (entries: IntersectionObserverEntry[]) => void) {}

      observe(element: Element): void {
        this.video = element;
        presentations.set(element, (isIntersecting) => {
          const rect = new DOMRect(0, 0, 100, 100);
          this.callback([
            {
              target: element,
              time: 0,
              isIntersecting,
              boundingClientRect: rect,
              rootBounds: rect,
              intersectionRect: isIntersecting ? rect : new DOMRect(),
              intersectionRatio: isIntersecting ? 1 : 0
            }
          ]);
        });
      }

      disconnect(): void {
        if (this.video) presentations.delete(this.video);
      }
    }
  );
  const stream = new MediaStream();
  enterRoom(10);
  peer('p10').camera = true;
  peer('p10').cameraStream = stream;
  await mount();

  const video = instanceOf(tile('p10').querySelector('.mobile-call-tile__video'), HTMLVideoElement, 'grid camera');
  const visibility = defined(presentations.get(video), 'camera visibility observer');
  visibility(false);
  await vi.advanceTimersByTimeAsync(300);
  expect(isCameraOffscreen(stream)).toBe(true);
  expect(tile('p10').querySelector('.mobile-call-tile__video')).toBe(video);
  expect(video.srcObject).toBe(stream);
  visibility(true);
  expect(isCameraOffscreen(stream)).toBe(false);

  useMobileCallUiStore().pinInFocus('p10');
  await nextTick();
  expect(variantOf('p10')).toBe('focus');
  expect(presentations.size).toBe(0);
  expect(isCameraOffscreen(stream)).toBe(false);
});

test('phone grid and duo keep their scene while the last speaker is recorded for focus', async () => {
  enterRoom(10);
  await mount();
  const ui = useMobileCallUiStore();
  const grid = ui.getMobileCallScene();
  peer('p10').speaking = true;
  await nextTick();
  peer('p10').speaking = false;
  await nextTick();
  expect(ui.getMobileCallScene()).toBe(grid);
  expect(variantOf('p10')).toBe('grid');
  ui.toggleMobileCallView();
  await nextTick();
  expect(variantOf('p10')).toBe('focus');

  ui.pinInFocus('p2');
  await nextTick();
  const pinned = ui.getMobileCallScene();
  peer('p3').speaking = true;
  await nextTick();
  expect(ui.getMobileCallScene()).toBe(pinned);
  ui.unpin();
  await nextTick();
  expect(variantOf('p3')).toBe('focus');

  for (const id of state.peers.keys()) if (id !== 'p3') state.peers.delete(id);
  peer('p3').camera = true;
  await nextTick();
  const duo = ui.getMobileCallScene();
  expect(duo.kind).toBe('duo');
  peer('p3').speaking = false;
  await nextTick();
  expect(ui.getMobileCallScene()).toBe(duo);
});

test('hiding phone chrome keeps the garland mounted so it can leave with the controls', async () => {
  useAppearanceStore().newYearSeason = true;
  useAppearanceStore().newYearDecor = true;
  enterRoom(3);
  await mount();
  const garland = defined(document.querySelector('.mobile-call__garland'), 'garland');
  const controls = defined(document.querySelector('.mobile-call__chrome'), 'controls');

  await tap('p1');
  expect(chrome()).toBe('hidden');
  expect(controls.hasAttribute('inert')).toBe(true);
  expect(document.querySelector('.mobile-call__garland')).toBe(garland);

  await tap('p1');
  expect(chrome()).toBe('visible');
  expect(controls.hasAttribute('inert')).toBe(false);
  expect(document.querySelector('.mobile-call__garland')).toBe(garland);
});

function videoOf(id: string, part: 'video' | 'backdrop' = 'video'): HTMLVideoElement {
  return instanceOf(tile(id).querySelector(`.mobile-call-tile__${part}`), HTMLVideoElement, `${part} of ${id}`);
}

// The first frames are over and the picture is shown.
async function startCamera(video: HTMLVideoElement): Promise<void> {
  await fireEvent(video, new Event('playing'));
  await vi.waitFor(() => {
    expect(video.style.opacity).toBe('');
    expect(video.style.width).toBe('');
  });
}

test('a camera keeps its video and backdrop through the grid, focus, the strip and back', async () => {
  const log = logVideos();
  try {
    const stream = new MediaStream();
    enterRoom(3);
    peer('p1').camera = true;
    peer('p1').cameraStream = stream;
    await mount();
    const ui = useMobileCallUiStore();
    const video = videoOf('p1');
    const backdrop = videoOf('p1', 'backdrop');
    await startCamera(video);

    for (const [variant, go] of [
      ['focus', () => ui.pinInFocus('p1')],
      ['strip', () => ui.pinInFocus('p2')],
      [
        'grid',
        () => {
          ui.unpin();
          ui.toggleMobileCallView();
        }
      ]
    ] as const) {
      go();
      await nextTick();
      expect(variantOf('p1')).toBe(variant);
      expect(videoOf('p1')).toBe(video);
      expect(videoOf('p1', 'backdrop')).toBe(backdrop);
      expect(video.className).toBe('mobile-call-tile__video');
      expect(video.getAttribute('data-vr-part')).toBe('participant-video');
      expect(backdrop.className).toBe('mobile-call-tile__backdrop');
      expect(backdrop.getAttribute('aria-hidden')).toBe('true');
      expect(video.style.opacity).toBe('');
      expect(parkedVideos()).toEqual([]);
    }
    expect(log.sources(video)).toEqual([stream]);
    expect(log.sources(backdrop)).toEqual([stream]);
  } finally {
    removeSourceLog();
  }
});

test('a swap face to face exchanges the two videos, and the small picture knows its shape at once', async () => {
  const log = logVideos();
  try {
    const mine = new MediaStream();
    const theirs = new MediaStream();
    enterRoom(1, { camera: true, cameraStream: mine });
    peer('p1').camera = true;
    peer('p1').cameraStream = theirs;
    state.localCameraStream = mine;
    await mount();
    const myVideo = videoOf('me');
    const theirVideo = videoOf('p1');
    // Their picture is wider than tall, and has been playing on the big screen.
    await sendFrames(theirVideo, 1280, 720);
    await startCamera(theirVideo);
    await startCamera(myVideo);
    expect(myVideo.style.objectFit).toBe('fill');

    await tap('me');
    await tap('me');
    expect(variantOf('me')).toBe('bleed');
    expect(videoOf('me')).toBe(myVideo);
    expect(videoOf('p1')).toBe(theirVideo);
    expect(myVideo.style.objectFit).toBe('');
    expect(myVideo.className).toBe('mobile-call-tile__video mobile-call-tile__video--mirrored');
    expect(theirVideo.style.objectFit).toBe('fill');
    expect(theirVideo.className).toBe('mobile-call-tile__video');
    expect(myVideo.style.opacity).toBe('');
    expect(theirVideo.style.opacity).toBe('');
    // No new frame has arrived: the shape comes from the video as it plays.
    expect(pipRatio()).toBeCloseTo(16 / 9);

    await tap('p1');
    expect(videoOf('me')).toBe(myVideo);
    expect(videoOf('p1')).toBe(theirVideo);
    expect(log.sources(myVideo)).toEqual([mine]);
    expect(log.sources(theirVideo)).toEqual([theirs]);
  } finally {
    removeSourceLog();
  }
});

test('turning the phone on its side and back hands the same video to the room stage', async () => {
  const log = logVideos();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      disconnect(): void {}
    }
  );
  try {
    const stream = new MediaStream();
    enterRoom(3);
    peer('p1').camera = true;
    peer('p1').cameraStream = stream;
    const ui = useMobileCallUiStore();
    render(
      defineComponent(() => () => [h(MobileCallStage), ui.isMobileCallActive() ? null : h(StageTiles)]),
      { global: { plugins: [pinia] } }
    );
    await nextTick();
    const video = videoOf('p1');
    await startCamera(video);

    turnPhone(false);
    await nextTick();
    expect(call()).toBeNull();
    expect(document.querySelector('.participant[data-peer-id="p1"] > video')).toBe(video);
    expect(video.className).toBe('participant__camera');
    expect(video.style.opacity).toBe('');

    turnPhone(true);
    await nextTick();
    expect(videoOf('p1')).toBe(video);
    expect(video.className).toBe('mobile-call-tile__video');
    expect(video.style.opacity).toBe('');
    expect(log.sources(video)).toEqual([stream]);
  } finally {
    removeSourceLog();
  }
});
