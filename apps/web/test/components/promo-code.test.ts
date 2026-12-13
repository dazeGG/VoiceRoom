import { fireEvent, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { HAT_IDS, type MyHats } from '@voiceroom/shared/contracts/hats';
import SettingsDialog from '@/features/home/components/settings/SettingsDialog.vue';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import { stubFetch } from '../fixtures/fetch';
import { authUser } from '../fixtures/users';
import { stubMatchMedia } from '../helpers/match-media';
import { stubOverlayDom } from '../helpers/overlay-dom';
import { renderWithApp } from '../helpers/render';

const hats: MyHats = {
  season: true,
  worn: null,
  heart: null,
  earned: [],
  progress: { antlersMinutes: 0, antlersGoalMinutes: 600 }
};

beforeEach(() => {
  stubOverlayDom();
  stubMatchMedia();
});
afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

function renderSettings(guest = false, user = authUser()) {
  return renderWithApp(SettingsDialog, {
    props: {
      tab: guest ? 'appearance' : 'profile',
      guest,
      user: guest ? null : user,
      notificationUsers: [],
      notificationRooms: [],
      loggingOut: false,
      securityHighlight: null
    }
  });
}

function promoEntry() {
  return screen.queryByRole('button', { name: 'Промокод' });
}

async function taps(count: number) {
  const target = screen.getByRole('button', { name: 'Приложение' });
  for (let i = 0; i < count; i++) await fireEvent.click(target);
}

async function openPromo() {
  await taps(10);
  await userEvent.click(await screen.findByRole('button', { name: 'Промокод' }));
  return within(await screen.findByRole('dialog', { name: 'Промокод' }));
}

test('only ten consecutive quick App presses reveal the promo entry and leave the dialog closed', async () => {
  stubFetch({});
  const now = vi.spyOn(performance, 'now').mockReturnValue(0);
  await renderSettings();
  await taps(1);
  expect(screen.getByText('VoiceRoom для компьютера')).toBeTruthy();
  expect(screen.queryByText(/^Сборка /)).toBeNull();
  await taps(8);
  expect(promoEntry()).toBeNull();
  now.mockReturnValue(3001);
  await taps(1);
  expect(promoEntry()).toBeNull();
  await fireEvent.click(screen.getByText('VoiceRoom для компьютера'));
  await taps(9);
  expect(promoEntry()).toBeNull();
  now.mockReturnValue(5000);
  await taps(1);
  expect(promoEntry()).toBeTruthy();
  expect(screen.queryByRole('dialog', { name: 'Промокод' })).toBeNull();
});

test('the revealed entry survives remounts for the same account', async () => {
  stubFetch({});
  const first = await renderSettings();
  await taps(10);
  first.unmount();

  const same = await renderSettings();
  await userEvent.click(await screen.findByRole('button', { name: 'Промокод' }));
  expect(await screen.findByRole('dialog', { name: 'Промокод' })).toBeTruthy();
  same.unmount();

  await renderSettings(false, authUser({ id: 'another-account' }));
  expect(promoEntry()).toBeNull();
});

test('guests have no promo trigger', async () => {
  stubFetch({});
  await renderSettings(true);
  expect(screen.queryByRole('button', { name: /^Сборка / })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Приложение' })).toBeNull();
  expect(promoEntry()).toBeNull();
  expect(screen.queryByRole('dialog', { name: 'Промокод' })).toBeNull();
});

test('successful redemption reports in place and the picker has every hat unlocked', async () => {
  const { calls } = stubFetch({
    'POST /api/promo/redeem': {
      body: {
        ok: true,
        reward: 'all_hats',
        hats: {
          ...hats,
          earned: [...HAT_IDS],
          progress: {
            antlersMinutes: 600,
            antlersGoalMinutes: 600
          }
        }
      }
    }
  });
  const { pinia } = await renderSettings();
  useMyHatsStore(pinia).hats = hats;
  const promo = await openPromo();
  await userEvent.type(promo.getByRole('textbox', { name: 'Код' }), 'fixture-promo{Enter}');
  expect(await promo.findByText('Все шапки открыты')).toBeTruthy();
  expect(calls.filter(({ url }) => url === '/api/promo/redeem')).toEqual([
    { method: 'POST', url: '/api/promo/redeem', body: { code: 'fixture-promo' } }
  ]);
  await userEvent.click(promo.getByRole('button', { name: 'Закрыть' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Профиль' }));
  for (const name of ['Компания', 'Рожки с гирляндой', 'Новогодняя ночь']) {
    expect(screen.getByRole('radio', { name }).hasAttribute('disabled')).toBe(false);
  }
});

test.each([
  [404, 'promo_code_not_found', 'Код не найден'],
  [409, 'promo_code_already_used', 'Код уже использован'],
  [429, 'rate_limited', 'Слишком много попыток, попробуйте позже']
])('a %s failure appears inside the promo dialog', async (status, code, message) => {
  stubFetch({ 'POST /api/promo/redeem': { status, body: { ok: false, code, error: 'server text' } } });
  await renderSettings();
  const promo = await openPromo();
  const input = promo.getByRole('textbox', { name: 'Код' });
  await userEvent.type(input, 'fixture-promo');
  await userEvent.click(promo.getByRole('button', { name: 'Активировать' }));
  expect(await promo.findByText(message)).toBeTruthy();
  await userEvent.type(input, '2');
  expect(promo.queryByText(message)).toBeNull();
});
