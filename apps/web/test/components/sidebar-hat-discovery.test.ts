// Accounts find the New Year hats in two places of the sidebar: a dismissable card and a
// profile menu item with a dot. Both open the hat section; neither shows out of season.

import { screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import type { MyHats } from '@voiceroom/shared/contracts/hats';
import Sidebar from '@/features/home/components/lobby/Sidebar.vue';
import { useHatSectionStore } from '@/entities/hats/hat-section.store';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import { useNotificationPreferencesStore } from '@/shared/notifications/preferences.store';
import { stubFetch } from '../fixtures/fetch.ts';
import { authUser } from '../fixtures/users.ts';
import { stubOverlayDom } from '../helpers/overlay-dom';
import { renderWithApp } from '../helpers/render.ts';
import { lobbyHost } from './harness/lobby-host';

stubOverlayDom();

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

async function renderSidebar(myHats: MyHats | null) {
  const { pinia } = await renderWithApp(
    lobbyHost(Sidebar, { user, onGoHome: vi.fn(), onOpenPeople: vi.fn(), onOpenSettings: vi.fn(), onToast: vi.fn() })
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
