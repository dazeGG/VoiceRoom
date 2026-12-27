import { fireEvent, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { nextTick } from 'vue';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { RBetaInvitation } from '@voiceroom/shared/contracts/r-beta';
import { state } from '@voiceroom/call/engine/core/room-runtime.store';
import { useCallActivityStore } from '@/shared/call-activity.store';
import { useToastsStore } from '@/features/home/model/toasts.store';
import { useRBetaStore } from '@/features/r-beta/r-beta.store';
import { recordMinute } from '@/features/r-beta/r-beta-load';
import RBetaHomeCard from '@/features/r-beta/RBetaHomeCard.vue';
import RBetaHost from '@/features/r-beta/RBetaHost.vue';
import { stubFetch } from '../fixtures/fetch';
import { FakeMediaStream } from '../helpers/fake-media';
import { stubMatchMedia } from '../helpers/match-media';
import { renderWithApp } from '../helpers/render';

const minute = 60_000;
const download = { version: '0.2.0', url: 'https://dl.voiceroom.ru/r/VoiceRoomR.exe', size: 1 };
const gain: RBetaInvitation['gain'] = { voiceCpu: 2.4, streamCpu: 4.5, voiceMemoryMb: 170, streamMemoryMb: 340 };
const none: RBetaInvitation['gain'] = { voiceCpu: null, streamCpu: null, voiceMemoryMb: null, streamMemoryMb: null };

function answer(body: Partial<RBetaInvitation> = {}) {
  return stubFetch({ '/api/r-beta': { body: { ok: true, invite: true, gain, download, ...body } } });
}

function desktopApp(): void {
  vi.stubGlobal('voiceRoomRuntime', { isDesktop: true, platform: 'win32' });
  vi.stubGlobal('voiceRoomDesktopLoad', { read: async () => null });
}

function minutes(mode: 'voice' | 'stream', count: number): void {
  for (let index = 0; index < count; index += 1) recordMinute(mode, 17.5, 840);
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  stubMatchMedia(['(prefers-reduced-motion: reduce)']);
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
});

afterEach(() => {
  state.localScreenStream = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

const user = () => userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function host() {
  const view = await renderWithApp(RBetaHost);
  return { ...view, store: useRBetaStore(), activity: useCallActivityStore() };
}

/** A call of `length`, sharing the screen all the way when asked, then left by the person. */
async function call(app: Awaited<ReturnType<typeof host>>, length: number, share = false, asked = false) {
  app.activity.active = true;
  if (share) {
    state.localScreenStream = new FakeMediaStream();
  }
  await pass(length);
  state.localScreenStream = null;
  app.activity.active = false;
  app.store.callLeft(asked);
  await pass(2000);
}

const invitation = () => screen.queryByRole('dialog', { name: 'VoiceRoom R' });

test('after a stream the first showing holds the cross and «Не сейчас» for three seconds', async () => {
  answer();
  const app = await host();
  await call(app, 6 * minute, true);

  const dialog = within(screen.getByRole('dialog', { name: 'VoiceRoom R' }));
  expect(dialog.getByText('Стрим закончился, 6 мин')).toBeTruthy();
  expect(dialog.getByText('Играйте и смотрите кино вместе')).toBeTruthy();
  const close = dialog.getByRole('button', { name: 'Закрыть, станет доступно через несколько секунд' });
  expect(close.hasAttribute('disabled')).toBe(true);
  expect(dialog.getByRole('button', { name: 'Не сейчас' }).hasAttribute('disabled')).toBe(true);
  expect(dialog.getByRole('button', { name: 'Скачать VoiceRoom R' }).hasAttribute('disabled')).toBe(false);
  await user().keyboard('{Escape}');
  await fireEvent.pointerDown(document.body);
  expect(invitation()).not.toBeNull();

  await pass(3000);
  await user().click(dialog.getByRole('button', { name: 'Закрыть' }));
  expect(invitation()).toBeNull();
  expect(useToastsStore().items.map((toast) => toast.message)).toEqual(['Напомним не раньше чем через месяц']);
});

test('a showing interrupted by a new call is no refusal, and the next one holds nothing', async () => {
  answer();
  desktopApp();
  const app = await host();
  await call(app, 11 * minute);
  expect(invitation()).not.toBeNull();

  app.activity.active = true;
  await nextTick();
  expect(invitation()).toBeNull();
  expect(useToastsStore().items).toEqual([]);
  app.activity.active = false;

  await call(app, 11 * minute);
  const dialog = within(screen.getByRole('dialog', { name: 'VoiceRoom R' }));
  expect(dialog.getByText('Звонки в 2 раза легче для процессора')).toBeTruthy();
  expect(dialog.getByRole('button', { name: 'Не сейчас' }).hasAttribute('disabled')).toBe(false);
  await user().keyboard('{Escape}');
  expect(invitation()).toBeNull();

  // Refused: the window does not come again.
  await call(app, 11 * minute);
  expect(invitation()).toBeNull();
});

test('nothing is shown during a call, after «Как прошёл звонок?», or when the endpoint is missing', async () => {
  stubFetch({ '/api/r-beta': { status: 404, body: { ok: false, error: 'not found' } } });
  desktopApp();
  const app = await host();
  await call(app, 11 * minute);
  expect(invitation()).toBeNull();
  expect(useToastsStore().items).toEqual([]);

  answer();
  await call(app, 11 * minute, false, true);
  expect(invitation()).toBeNull();
});

test('it waits for the window to be in front and for another dialog to close', async () => {
  answer();
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  const app = await host();
  await call(app, 6 * minute, true);
  expect(invitation()).toBeNull();

  const other = document.body.appendChild(document.createElement('div'));
  other.setAttribute('role', 'dialog');
  other.setAttribute('aria-modal', 'true');
  focus.mockReturnValue(true);
  await pass(5000);
  expect(invitation()).toBeNull();

  window.dispatchEvent(new Event('focus'));
  await pass(100);
  expect(invitation()).toBeNull();

  other.remove();
  await pass(100);
  expect(invitation()).not.toBeNull();
});

test('an app left in the background gives the invitation up after two hours and stops listening', async () => {
  answer();
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  const app = await host();
  await call(app, 6 * minute, true);
  await pass(120 * minute);
  focus.mockReturnValue(true);
  window.dispatchEvent(new Event('focus'));
  await pass(1000);
  expect(invitation()).toBeNull();
  expect(sessionStorage.getItem('voice-room:r-beta:pending')).toBeNull();
});

test('without a number the stream window makes no claim and draws no bars', async () => {
  answer({ gain: none });
  desktopApp();
  const app = await host();
  await call(app, 6 * minute, true);
  const dialog = screen.getByRole('dialog', { name: 'VoiceRoom R' });
  expect(within(dialog).getByText('Для стримов и кино')).toBeTruthy();
  expect(within(dialog).getAllByRole('listitem')).toHaveLength(3);
  expect(dialog.querySelector('.r-race')).toBeNull();
  expect(within(dialog).queryByRole('button', { name: 'Сравнить на моём компьютере' })).toBeNull();
  expect(within(dialog).getByRole('button', { name: 'Скачать VoiceRoom R' })).toBeTruthy();
});

test('the voice window is not shown without its numbers', async () => {
  answer({ gain: none });
  desktopApp();
  const app = await host();
  await call(app, 11 * minute);
  expect(invitation()).toBeNull();
});

test('the comparison shows medians and the forecast, explains itself and downloads', async () => {
  answer();
  desktopApp();
  vi.stubGlobal('voiceRoomDesktopLoad', {
    read: async () => null,
    hardware: async () => ({ cpu: 'AMD Ryzen 5 3600', memoryGb: 16 })
  });
  minutes('stream', 20);
  const clicked: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push(this.href);
  });
  const app = await host();
  await call(app, 6 * minute, true);
  await user().click(screen.getByRole('button', { name: 'Сравнить на моём компьютере' }));

  const compare = screen.getByRole('dialog', { name: 'VoiceRoom на вашем компьютере' });
  expect(within(compare).getByRole('radio', { name: 'Голос' }).hasAttribute('disabled')).toBe(true);
  expect(within(compare).getByRole('radio', { name: 'Показ экрана' }).getAttribute('aria-checked')).toBe('true');
  expect(within(compare).getAllByText('В 4 раза')).toHaveLength(2);
  expect(within(compare).getAllByText('≈ 3,9 %')).toHaveLength(2);
  expect(within(compare).getAllByText('На 500 МБ')).toHaveLength(2);
  expect(within(compare).getByText('17,5 %')).toBeTruthy();

  await user().click(within(compare).getByRole('button', { name: 'Как мы считаем' }));
  const how = screen.getByRole('dialog', { name: 'Как мы считаем' });
  expect(await within(how).findByText('AMD Ryzen 5 3600')).toBeTruthy();
  await user().click(within(how).getByRole('button', { name: 'Вернуться к сравнению' }));
  await user().click(screen.getByRole('button', { name: 'Скачать VoiceRoom R' }));
  expect(clicked).toEqual([download.url]);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(useToastsStore().items.map((toast) => toast.message)).toEqual(['VoiceRoom R скачивается']);
});

test('with too few minutes it shows how far the collecting has got', async () => {
  answer();
  desktopApp();
  minutes('voice', 25);
  const app = await host();
  await call(app, 11 * minute);
  await user().click(screen.getByRole('button', { name: 'Сравнить на моём компьютере' }));
  const few = screen.getByRole('dialog', { name: 'Сравнение ещё собирается' });
  expect(within(few).getByText('25 мин из 1 ч')).toBeTruthy();
  expect(within(few).getByText('0 из 20 мин')).toBeTruthy();
});

test('a ring puts the invitation away', async () => {
  answer();
  const app = await host();
  await call(app, 6 * minute, true);
  expect(invitation()).not.toBeNull();
  app.store.interrupt();
  await nextTick();
  expect(invitation()).toBeNull();
});

test('a month after the first no, the home card offers once more and its cross is the last word', async () => {
  answer();
  localStorage.setItem(
    'voice-room:r-beta',
    JSON.stringify({ refusals: 1, silentUntil: Date.now() - 1, downloaded: false, shown: true })
  );
  await renderWithApp(RBetaHomeCard);
  await pass(100);
  expect(screen.getByRole('heading', { name: 'Тот же VoiceRoom, только легче' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Скачать VoiceRoom R' })).toBeTruthy();

  await user().click(screen.getByRole('button', { name: 'Скрыть' }));
  expect(screen.queryByRole('heading', { name: 'Тот же VoiceRoom, только легче' })).toBeNull();
  expect(useToastsStore().items.map((toast) => toast.message)).toEqual(['Больше не будем напоминать']);
  expect(JSON.parse(localStorage.getItem('voice-room:r-beta') ?? '{}')).toMatchObject({ refusals: 2 });
});

test('a hang-up reported before the call is torn down invites once it is', async () => {
  answer();
  const app = await host();
  app.activity.active = true;
  state.localScreenStream = new FakeMediaStream();
  await pass(6 * minute);
  app.store.callLeft(false);
  state.localScreenStream = null;
  app.activity.active = false;
  await pass(2000);
  expect(invitation()).not.toBeNull();
});
