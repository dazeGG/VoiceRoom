// Accounts find the New Year hats in two places of the sidebar: a dismissable card and a
// profile menu item with a dot. Both open the hat section; neither shows out of season.

import { screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { MyHats } from '@voiceroom/shared/contracts/hats';
import Sidebar from '@/features/home/components/lobby/Sidebar.vue';
import SidebarRail from '@/features/home/components/lobby/SidebarRail.vue';
import { useHatSectionStore } from '@/entities/hats/hat-section.store';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import { ANIMATIONS_NOTICE_STORAGE_KEY, useAppearanceStore } from '@/shared/appearance/appearance.store';
import { useNotificationPreferencesStore } from '@/shared/notifications/preferences.store';
import { stubFetch } from '../fixtures/fetch.ts';
import { authUser } from '../fixtures/users.ts';
import { stubOverlayDom } from '../helpers/overlay-dom';
import { renderWithApp } from '../helpers/render.ts';
import { lobbyHost } from './harness/lobby-host';

stubOverlayDom();

// The animations notice takes the same slot; its own tests at the end bring it back.
beforeEach(() => localStorage.setItem(ANIMATIONS_NOTICE_STORAGE_KEY, 'true'));
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

const user = authUser({ id: 'ada', login: 'ada', displayName: 'Ада', feedbackCardHidden: true });

function hats(overrides: Partial<MyHats> = {}): MyHats {
  return {
    season: true,
    worn: null,
    heart: null,
    earned: [],
    progress: { antlersMinutes: 0, antlersGoalMinutes: 600 },
    ...overrides
  };
}

async function renderSidebar(myHats: MyHats | null, account = user) {
  const { pinia } = await renderWithApp(
    lobbyHost(Sidebar, {
      user: account,
      onGoHome: vi.fn(),
      onOpenPeople: vi.fn(),
      onOpenSettings: vi.fn(),
      onToast: vi.fn()
    })
  );
  useNotificationPreferencesStore(pinia).prepareNotificationPreferences(user.id, false, 'online');
  useMyHatsStore(pinia).hats = myHats;
  return { store: useMyHatsStore(pinia), section: useHatSectionStore(pinia) };
}

const card = () => screen.queryByRole('region', { name: 'Новогодние шапки' });

test('the card invites an account without a hat, and its button asks for the hat section', async () => {
  stubFetch({});
  const { section } = await renderSidebar(hats());

  const promo = await screen.findByRole('region', { name: 'Новогодние шапки' });
  expect(promo.querySelectorAll('.ui-avatar-hat')).toHaveLength(3);
  await userEvent.click(within(promo).getByRole('button', { name: 'Выбрать шапку' }));
  expect(section.pending).toBe(true);
});

test('dismissing the card tells the server and keeps it away', async () => {
  const { calls } = stubFetch({
    'POST /api/hats/promo-hidden': { body: { ok: true, hats: hats({ promoHidden: true }) } }
  });
  const { store } = await renderSidebar(hats());

  await userEvent.click(
    within(await screen.findByRole('region', { name: 'Новогодние шапки' })).getByRole('button', { name: 'Скрыть' })
  );

  await vi.waitFor(() => expect(card()).toBeNull());
  expect(calls.map((call) => call.url)).toEqual(['/api/hats/promo-hidden']);
  expect(store.hats?.promoHidden).toBe(true);
});

const feedbackCard = () => screen.queryByRole('region', { name: 'Как вам VoiceRoom?' });
const withFeedback = { ...user, feedbackCardHidden: false };

test('the hat card takes the place of the feedback card, which does not pop up when it is dismissed', async () => {
  stubFetch({
    'POST /api/hats/promo-hidden': { body: { ok: true, hats: hats({ promoHidden: true }) } }
  });
  await renderSidebar(hats(), withFeedback);
  await vi.waitFor(() => expect(card()).not.toBeNull());
  expect(feedbackCard()).toBeNull();

  await userEvent.click(screen.getByRole('button', { name: 'Скрыть' }));
  await vi.waitFor(() => expect(card()).toBeNull());
  expect(feedbackCard()).toBeNull();
});

test.each([
  ['the hat card was dismissed on an earlier visit', hats({ promoHidden: true })],
  ['a hat is worn', hats({ worn: 'knit' })],
  ['the season is over', hats({ season: false })],
  ['the hats could not be loaded', null]
])('the feedback card shows when %s', async (_name, state) => {
  stubFetch({});
  await renderSidebar(state, withFeedback);
  await vi.waitFor(() => expect(feedbackCard()).not.toBeNull());
  expect(card()).toBeNull();
});

test('neither card shows until the first answer about hats arrives', async () => {
  let answer = (_response: Response): void => {};
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)))
  );
  const { store } = await renderSidebar(null, withFeedback);
  const loading = store.refresh();
  await vi.waitFor(() => expect(feedbackCard()).toBeNull());

  answer(Response.json({ ok: true, hats: hats() }));
  await loading;
  await vi.waitFor(() => expect(card()).not.toBeNull());
  expect(feedbackCard()).toBeNull();
});

test('the collapsed sidebar offers hats in place of the feedback button', async () => {
  stubFetch({});
  const { pinia } = await renderWithApp(
    lobbyHost(SidebarRail, { user: withFeedback, activeVoice: null, onOpenPeople: vi.fn() })
  );
  expect(screen.getByRole('button', { name: 'Написать разработчику' })).toBeTruthy();

  useMyHatsStore(pinia).hats = hats();
  await userEvent.click(await screen.findByRole('button', { name: 'Выбрать шапку' }));
  expect(useHatSectionStore(pinia).pending).toBe(true);
  expect(screen.queryByRole('button', { name: 'Написать разработчику' })).toBeNull();
});

test.each([
  ['a hat is worn', hats({ worn: 'knit' })],
  ['it was dismissed on another device', hats({ promoHidden: true })],
  ['the season is over', hats({ season: false })]
])('the card is not shown when %s', async (_name, state) => {
  stubFetch({});
  await renderSidebar(state);
  expect(card()).toBeNull();
});

test('the profile menu offers the hat section with a dot until a hat is chosen', async () => {
  stubFetch({});
  const { section, store } = await renderSidebar(hats({ promoHidden: true }));

  await userEvent.click(screen.getByRole('button', { name: /Ада/ }));
  const item = await screen.findByRole('menuitem', { name: 'Новогодняя шапка' });
  expect(item.querySelector('.ui-badge--dot')).toBeTruthy();
  await userEvent.click(item);
  expect(section.pending).toBe(true);
  await vi.waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

  store.hats = hats({ worn: 'santa' });
  await userEvent.click(screen.getByRole('button', { name: /Ада/ }));
  expect(
    (await screen.findByRole('menuitem', { name: 'Новогодняя шапка' })).querySelector('.ui-badge--dot')
  ).toBeNull();
});

test('out of season the profile menu has no hat item', async () => {
  stubFetch({});
  await renderSidebar(hats({ season: false }));
  await userEvent.click(screen.getByRole('button', { name: /Ада/ }));
  await screen.findByRole('menu', { name: 'Статус пользователя' });
  expect(screen.queryByRole('menuitem', { name: 'Новогодняя шапка' })).toBeNull();
});

const notice = () => screen.queryByRole('region', { name: 'VoiceRoom тормозит?' });

async function renderWithNotice() {
  localStorage.removeItem(ANIMATIONS_NOTICE_STORAGE_KEY);
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 23) });
  stubFetch({});
  return renderSidebar(hats(), withFeedback);
}

test('the animations notice comes first, turns the animations off and leaves the slot empty', async () => {
  await renderWithNotice();
  expect(notice()).not.toBeNull();
  expect(card()).toBeNull();

  await userEvent.click(screen.getByRole('button', { name: 'Выключить анимации' }));
  const appearance = useAppearanceStore();
  expect(appearance.decorAnimations).toBe(false);
  expect(notice()).toBeNull();
  expect(card()).toBeNull();
  expect(feedbackCard()).toBeNull();
  appearance.setDecorAnimations(true);
});

test('hiding the animations notice keeps the animations and is remembered', async () => {
  await renderWithNotice();
  await userEvent.click(screen.getByRole('button', { name: 'Скрыть' }));

  expect(notice()).toBeNull();
  expect(useAppearanceStore().decorAnimations).toBe(true);
  expect(localStorage.getItem(ANIMATIONS_NOTICE_STORAGE_KEY)).toBe('true');
});

test('the animations notice does not show out of season', async () => {
  localStorage.removeItem(ANIMATIONS_NOTICE_STORAGE_KEY);
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2027, 0, 20) });
  stubFetch({});
  await renderSidebar(hats({ season: false }), withFeedback);
  expect(notice()).toBeNull();
  expect(feedbackCard()).not.toBeNull();
});
