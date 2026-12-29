import { fireEvent, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { nextTick } from 'vue';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { state } from '@voiceroom/call/engine/core/room-runtime.store';
import { OFFICIAL_ACCOUNT_ID } from '@voiceroom/shared/official-account';
import { useSessionStore } from '@/features/auth/session.store';
import { useLobbyStore } from '@/features/home/model/lobby.store';
import { useToastsStore } from '@/features/home/model/toasts.store';
import RBetaHomeCard from '@/features/r-beta/RBetaHomeCard.vue';
import RBetaHost from '@/features/r-beta/RBetaHost.vue';
import { useRBetaStore } from '@/features/r-beta/r-beta.store';
import { useCallActivityStore } from '@/shared/call-activity.store';
import { directMessage } from '../fixtures/answers';
import { stubFetch, type Reply } from '../fixtures/fetch';
import { authUser } from '../fixtures/users';
import { FakeMediaStream } from '../helpers/fake-media';
import { stubMatchMedia } from '../helpers/match-media';
import { renderWithApp } from '../helpers/render';

const minute = 60_000;
const invitationAnswer = (apply: boolean) => ({
  body: {
    ok: true,
    apply,
    invite: false,
    gain: { voiceCpu: null, streamCpu: null, voiceMemoryMb: null, streamMemoryMb: null },
    download: null
  }
});
const letterRoute = `POST /api/dm/${OFFICIAL_ACCOUNT_ID}`;
const sent: Reply = { body: { ok: true, message: directMessage() } };

function api({ apply = true, dm = sent }: { apply?: boolean; dm?: Reply } = {}) {
  return stubFetch({ '/api/r-beta': invitationAnswer(apply), [letterRoute]: dm });
}

function desktopApp(): void {
  vi.stubGlobal('voiceRoomRuntime', { isDesktop: true, platform: 'win32' });
  vi.stubGlobal('voiceRoomDesktopLoad', {
    read: async () => null,
    hardware: async () => ({ cpu: 'AMD Ryzen 5 3600', memoryGb: 16 })
  });
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  stubMatchMedia(['(prefers-reduced-motion: reduce)']);
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  state.localScreenStream = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'userAgentData');
  localStorage.clear();
  sessionStorage.clear();
});

const user = () => userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function host({ route = '/app', account = authUser() } = {}) {
  const view = await renderWithApp(RBetaHost, { route });
  useSessionStore().setUser(account);
  await nextTick();
  return { ...view, store: useRBetaStore(), activity: useCallActivityStore() };
}

/** A call of `length`, sharing the screen all the way when asked, then left by the person. */
async function call(app: Awaited<ReturnType<typeof host>>, length: number, share = false, asked = false) {
  app.activity.active = true;
  if (share) state.localScreenStream = new FakeMediaStream();
  await pass(length);
  state.localScreenStream = null;
  app.activity.active = false;
  app.store.callLeft(asked);
  await pass(2000);
}

const invitation = () => screen.queryByRole('dialog', { name: 'VoiceRoom R' });
const form = () => screen.queryByRole('dialog', { name: 'Заявка в тест' });
const openDm = () => vi.spyOn(useLobbyStore(), 'openDm').mockResolvedValue();

async function toForm(app: Awaited<ReturnType<typeof host>>) {
  await call(app, 11 * minute);
  await user().click(screen.getByRole('button', { name: 'Хочу в тест' }));
  await pass(10);
  return within(screen.getByRole('dialog', { name: 'Заявка в тест' }));
}

test('the first showing holds the cross and «Не сейчас» for three seconds, not the main button', async () => {
  api();
  const app = await host();
  await call(app, 6 * minute, true);

  const dialog = within(screen.getByRole('dialog', { name: 'VoiceRoom R' }));
  const close = dialog.getByRole('button', { name: 'Закрыть, станет доступно через несколько секунд' });
  expect(close.hasAttribute('disabled')).toBe(true);
  expect(dialog.getByRole('button', { name: 'Не сейчас' }).hasAttribute('disabled')).toBe(true);
  expect(dialog.getByRole('button', { name: 'Хочу в тест' }).hasAttribute('disabled')).toBe(false);
  await user().keyboard('{Escape}');
  await fireEvent.pointerDown(document.body);
  expect(invitation()).not.toBeNull();

  await pass(3000);
  await user().click(dialog.getByRole('button', { name: 'Закрыть' }));
  expect(invitation()).toBeNull();
  expect(useToastsStore().items.map((toast) => toast.message)).toEqual(['Напомним не раньше чем через месяц']);
  await call(app, 11 * minute);
  expect(invitation()).toBeNull();
});

test('a browser is told what R can do, the Windows app how it compares', async () => {
  api();
  const app = await host();
  await call(app, 11 * minute);
  const web = within(screen.getByRole('dialog', { name: 'VoiceRoom R' }));
  expect(web.getByText('Приложение для Windows на Rust, всего 26 МБ')).toBeTruthy();
  expect(web.getByText('Оверлей в играх')).toBeTruthy();
  expect(web.getByText('В браузере всё останется как было')).toBeTruthy();
  expect(web.queryByText('меньше памяти')).toBeNull();

  app.store.interrupt();
  desktopApp();
  await call(app, 11 * minute);
  const dialog = within(screen.getByRole('dialog', { name: 'VoiceRoom R' }));
  expect(dialog.getByText('Тот же VoiceRoom, переписанный на Rust')).toBeTruthy();
  expect(dialog.getByText('меньше памяти')).toBeTruthy();
  expect(dialog.getAllByText('100 МБ').length).toBeGreaterThan(0);
  expect(dialog.getAllByText('0,8 %').length).toBeGreaterThan(0);
  expect(dialog.getAllByText('1440p, 60 к/с').length).toBeGreaterThan(0);
  expect(dialog.getByText('* Результаты тестов на железе тестеров, на вашем компьютере могут отличаться')).toBeTruthy();
});

test('nobody is invited without a place, an account, Windows or a long enough call', async () => {
  api({ apply: false });
  const app = await host();
  await call(app, 11 * minute);
  expect(invitation()).toBeNull();

  const { calls } = api();
  await call(app, 4 * minute, true);
  await call(app, 11 * minute, false, true);
  useSessionStore().setUser(null);
  await call(app, 11 * minute);
  useSessionStore().setUser(authUser());
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh)');
  await call(app, 11 * minute);
  expect(invitation()).toBeNull();
  expect(calls).toEqual([]);
});

test('a call or a ring puts it away without counting, and the next showing holds nothing', async () => {
  api();
  const app = await host();
  await call(app, 11 * minute);
  app.activity.active = true;
  await nextTick();
  expect(invitation()).toBeNull();
  expect(useToastsStore().items).toEqual([]);
  app.activity.active = false;

  await call(app, 11 * minute);
  expect(screen.getByRole('button', { name: 'Не сейчас' }).hasAttribute('disabled')).toBe(false);
  app.store.interrupt();
  await nextTick();
  expect(invitation()).toBeNull();
});

test('it waits for the window to be in front and for another dialog to close', async () => {
  api();
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  const app = await host();
  await call(app, 11 * minute);
  expect(invitation()).toBeNull();

  const other = document.body.appendChild(document.createElement('div'));
  other.setAttribute('role', 'dialog');
  other.setAttribute('aria-modal', 'true');
  focus.mockReturnValue(true);
  window.dispatchEvent(new Event('focus'));
  await pass(100);
  expect(invitation()).toBeNull();

  other.remove();
  await pass(100);
  expect(invitation()).not.toBeNull();
});

test('an app left in the background gives the invitation up after two hours', async () => {
  api();
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  const app = await host();
  await call(app, 11 * minute);
  await pass(120 * minute);
  focus.mockReturnValue(true);
  window.dispatchEvent(new Event('focus'));
  await pass(1000);
  expect(invitation()).toBeNull();
  expect(sessionStorage.getItem('voice-room:r-beta:pending')).toBeNull();
});

test('the form shows exactly what will be sent, sends it once and opens the chat', async () => {
  const { calls } = api();
  desktopApp();
  Object.defineProperty(navigator, 'userAgentData', {
    configurable: true,
    value: { getHighEntropyValues: async () => ({ platformVersion: '15.0.0' }) }
  });
  const app = await host();
  const open = openDm();
  const dialog = await toForm(app);
  expect(invitation()).toBeNull();
  expect(dialog.getByText('AMD Ryzen 5 3600, 16 ГБ, Windows 11')).toBeTruthy();
  expect(calls.filter((entry) => entry.method === 'POST')).toEqual([]);

  await user().click(dialog.getByRole('button', { name: 'Отправить заявку' }));
  expect(dialog.getByRole('alert').textContent).toBe('Выберите хотя бы одно');
  expect(calls.filter((entry) => entry.method === 'POST')).toEqual([]);

  await user().click(dialog.getByRole('button', { name: 'Стримлю игры' }));
  expect(dialog.queryByRole('alert')).toBeNull();
  await user().type(dialog.getByRole('textbox', { name: /Что хочется улучшить/ }), 'Оверлей');
  const send = dialog.getByRole('button', { name: 'Отправить заявку' });
  void fireEvent.click(send);
  void fireEvent.click(send);
  await pass(100);

  const posts = calls.filter((entry) => entry.method === 'POST');
  expect(posts).toHaveLength(1);
  expect(posts[0]?.body).toMatchObject({
    text: [
      'Хочу в закрытый тест VoiceRoom R.',
      'В VoiceRoom я стримлю игры.',
      'Хочется улучшить: Оверлей',
      'Компьютер: AMD Ryzen 5 3600, 16 ГБ, Windows 11'
    ].join('\n')
  });
  expect(posts[0]?.body).toHaveProperty('idempotencyKey');
  expect(form()).toBeNull();
  await vi.waitFor(() => expect(open).toHaveBeenCalledWith(OFFICIAL_ACCOUNT_ID));
  expect(useToastsStore().items).toEqual([]);

  // Applied: neither the window nor the card again, for this account only.
  await call(app, 11 * minute);
  expect(invitation()).toBeNull();
  useSessionStore().setUser(authUser({ id: '33333333-3333-4333-8333-333333333333' }));
  await call(app, 11 * minute);
  expect(invitation()).not.toBeNull();
});

test('a failure keeps what was typed, and the retry is the same message', async () => {
  let fail = true;
  const { calls } = api({
    dm: () => (fail ? { status: 500, body: { ok: false, error: 'Сервер недоступен' } } : sent)
  });
  const app = await host({ route: '/privacy' });
  const dialog = await toForm(app);
  await user().click(dialog.getByRole('button', { name: 'Общаюсь в играх' }));
  await user().type(dialog.getByRole('textbox'), 'Звук');
  await user().click(dialog.getByRole('button', { name: 'Отправить заявку' }));
  await pass(100);
  expect(dialog.getByRole('alert').textContent).toBe('Сервер недоступен');
  expect(dialog.getByRole('textbox')).toHaveProperty('value', 'Звук');
  expect(dialog.getByRole('button', { name: 'Общаюсь в играх' }).getAttribute('aria-pressed')).toBe('true');

  fail = false;
  await user().click(dialog.getByRole('button', { name: 'Отправить заявку' }));
  await pass(100);
  const [first, second] = calls.filter((entry) => entry.method === 'POST');
  expect(second?.body).toEqual(first?.body);
  // Outside the lobby the address leads to the chat.
  await vi.waitFor(() => expect(app.router.currentRoute.value.query.dm).toBe(OFFICIAL_ACCOUNT_ID));
});

test('the switch leaves the computer out, and nothing known hides the block', async () => {
  const { calls } = api();
  desktopApp();
  const app = await host();
  openDm();
  const dialog = await toForm(app);
  await user().click(dialog.getByRole('switch', { name: 'Приложить данные о компьютере' }));
  await user().click(dialog.getByRole('button', { name: 'Смотрю кино с друзьями' }));
  await user().click(dialog.getByRole('button', { name: 'Отправить заявку' }));
  await pass(100);
  expect(calls.find((entry) => entry.method === 'POST')?.body).toMatchObject({
    text: 'Хочу в закрытый тест VoiceRoom R.\nВ VoiceRoom я смотрю кино с друзьями.'
  });

  localStorage.clear();
  vi.stubGlobal('voiceRoomDesktopLoad', { read: async () => null });
  app.store.openForm('card');
  await pass(10);
  expect(within(screen.getByRole('dialog')).queryByRole('switch')).toBeNull();
});

test('closing the form that came from the window is a no, with a way back', async () => {
  api();
  const app = await host();
  const dialog = await toForm(app);
  await user().click(dialog.getByRole('button', { name: 'Закрыть' }));
  expect(form()).toBeNull();
  expect(useToastsStore().items.map((toast) => toast.message)).toEqual(['Напомним не раньше чем через месяц']);
});

const afterFirstNo = () =>
  localStorage.setItem('voice-room:r-beta', JSON.stringify({ refusals: 1, silentUntil: Date.now() - 1, shown: true }));

async function home(account = authUser()) {
  const view = await renderWithApp(RBetaHomeCard);
  useSessionStore().setUser(account);
  await useRBetaStore().loadCard();
  await nextTick();
  return view;
}

const cardTitle = () => screen.queryByRole('heading', { name: 'Ищем первых тестеров VoiceRoom R' });

test('a month after the first no, the card opens the form and its cross is the last word', async () => {
  api();
  afterFirstNo();
  await home();
  expect(cardTitle()).not.toBeNull();
  expect(
    screen.getByText('Это приложение для Windows: стримы до 2K, кино вместе без эха и оверлей в играх.')
  ).toBeTruthy();

  await user().click(screen.getByRole('button', { name: 'Хочу в тест' }));
  const store = useRBetaStore();
  expect(store.view).toBe('form');
  store.closeForm();
  expect(useToastsStore().items).toEqual([]);

  await user().click(screen.getByRole('button', { name: 'Скрыть' }));
  expect(cardTitle()).toBeNull();
  expect(useToastsStore().items.map((toast) => toast.message)).toEqual(['Больше не будем напоминать']);
  await store.loadCard();
  expect(cardTitle()).toBeNull();
});

test('the card speaks of the app in the app, and is gone for an account that applied', async () => {
  api();
  desktopApp();
  afterFirstNo();
  await home();
  expect(screen.getByText(/в 4 раза меньше памяти/)).toBeTruthy();

  localStorage.setItem('voice-room:r-beta:applied', JSON.stringify([authUser().id]));
  await useRBetaStore().loadCard();
  await nextTick();
  expect(cardTitle()).toBeNull();
});

test('a hang-up reported before the call is torn down invites once it is', async () => {
  api();
  const app = await host();
  app.activity.active = true;
  await pass(11 * minute);
  app.store.callLeft(false);
  app.activity.active = false;
  await pass(2000);
  expect(invitation()).not.toBeNull();
});

const signedIn = async (route: string, account: ReturnType<typeof authUser> | null = authUser()) => {
  const view = await renderWithApp(RBetaHost, { route });
  useSessionStore().setUser(account);
  await pass(100);
  return view;
};

test('«?r-test» opens the form at once, past refusals and on any system, and leaves the address', async () => {
  api();
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh)');
  localStorage.setItem('voice-room:r-beta', JSON.stringify({ refusals: 2, silentUntil: 0, shown: true }));
  const view = await signedIn('/app?r-test&x=1');
  expect(form()).not.toBeNull();
  expect(invitation()).toBeNull();
  expect(view.router.currentRoute.value.query).toEqual({ x: '1' });

  // Closing it is not a refusal.
  await user().click(screen.getByRole('button', { name: 'Закрыть' }));
  expect(form()).toBeNull();
  expect(useToastsStore().items).toEqual([]);
  expect(JSON.parse(localStorage.getItem('voice-room:r-beta') ?? '{}')).toMatchObject({ refusals: 2 });
  expect(localStorage.getItem('voice-room:r-beta:link')).toBeNull();
});

test('the wish of «?r-test» survives signing in', async () => {
  api();
  const view = await signedIn('/app?r-test', null);
  expect(form()).toBeNull();
  expect(view.router.currentRoute.value.fullPath).toBe('/app');
  await pass(50 * minute);
  useSessionStore().setUser(authUser());
  await pass(100);
  expect(form()).not.toBeNull();
});

test('a wish older than an hour is dropped', async () => {
  const { calls } = api();
  await signedIn('/app?r-test', null);
  await pass(61 * minute);
  useSessionStore().setUser(authUser());
  await pass(100);
  expect(form()).toBeNull();
  expect(calls).toEqual([]);
});

test('«?r-test» leads an account that applied to the chat, and does nothing without a place', async () => {
  const { calls } = api({ apply: false });
  const refusedAccess = await signedIn('/app?r-test');
  expect(form()).toBeNull();
  expect(refusedAccess.router.currentRoute.value.fullPath).toBe('/app');
  expect(calls).toHaveLength(1);
  refusedAccess.unmount();

  localStorage.setItem('voice-room:r-beta:applied', JSON.stringify([authUser().id]));
  const view = await signedIn('/app?r-test');
  expect(form()).toBeNull();
  await vi.waitFor(() => expect(view.router.currentRoute.value.query.dm).toBe(OFFICIAL_ACCOUNT_ID));
});
