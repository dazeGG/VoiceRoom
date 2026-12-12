import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import type { MyHats } from '@voiceroom/shared/contracts/hats';
import HatSettings from '@/features/home/components/settings/HatSettings.vue';
import { useHatSectionStore } from '@/entities/hats/hat-section.store';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import { defined } from '../helpers/assert.ts';
import { stubFetch } from '../fixtures/fetch';
import { renderWithApp } from '../helpers/render.ts';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function hats(overrides: Partial<MyHats> = {}): MyHats {
  return {
    season: true,
    worn: 'santa',
    heart: null,
    earned: ['party'],
    progress: { antlersMinutes: 360, antlersGoalMinutes: 600 },
    ...overrides
  };
}

const props = { name: 'Анна', src: null, colorKey: 'blue' };

test('the picker offers free and earned hats, locks the rest and shows the antlers progress', async () => {
  const { pinia } = await renderWithApp(HatSettings, { props });
  useMyHatsStore(pinia).hats = hats();

  expect(await screen.findByRole('radio', { name: 'Красная', checked: true })).toBeTruthy();
  expect(screen.getByRole('radio', { name: 'Компания' }).hasAttribute('disabled')).toBe(false);
  const antlers = screen.getByRole('radio', { name: 'Рожки с гирляндой' });
  expect(antlers.hasAttribute('disabled')).toBe(true);
  expect(antlers.textContent).toContain('10 часов в голосе · 6 из 10');
  expect(screen.getByRole('radio', { name: 'Новогодняя ночь' }).hasAttribute('disabled')).toBe(true);
  expect(screen.getByText('После 14 января в профиле останется только шапка с сердечком.')).toBeTruthy();
});

test('choosing a hat and the heart save through the API, and a refusal shows in place', async () => {
  const { calls } = stubFetch({
    'PUT /api/hats/worn': { body: { ok: true, hats: hats({ worn: 'party' }) } },
    'PUT /api/hats/heart': { body: { ok: true, hats: hats({ worn: 'party', heart: 'party' }) } }
  });
  const { pinia } = await renderWithApp(HatSettings, { props });
  const store = useMyHatsStore(pinia);
  store.hats = hats();

  await userEvent.click(await screen.findByRole('radio', { name: 'Компания' }));
  await expect.poll(() => store.hats?.worn).toBe('party');
  await userEvent.click(defined(screen.getAllByRole('button', { name: 'Любимая' })[2], 'party heart'));
  await expect.poll(() => store.heartHat).toBe('party');
  expect(calls.map((call) => [call.url, call.body])).toEqual([
    ['/api/hats/worn', { hat: 'party' }],
    ['/api/hats/heart', { hat: 'party' }]
  ]);

  stubFetch({
    'PUT /api/hats/worn': { status: 409, body: { ok: false, error: 'closed', code: 'hat_season_closed' } }
  });
  await userEvent.click(screen.getByRole('radio', { name: 'Вязаная' }));
  expect(await screen.findByText('Праздничные шапки сейчас недоступны')).toBeTruthy();
});

test('the section stays hidden out of the season and before the hats are loaded', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 6, 1));
  const { pinia } = await renderWithApp(HatSettings, { props });
  const store = useMyHatsStore(pinia);
  expect(screen.queryByRole('radiogroup')).toBeNull();

  store.hats = hats({ season: false });
  await Promise.resolve();
  expect(screen.queryByRole('radiogroup')).toBeNull();
});

test('a request for the hat section scrolls it into view once and is answered', async () => {
  const scrollIntoView = vi.fn();
  Element.prototype.scrollIntoView = scrollIntoView;
  const { pinia } = await renderWithApp(HatSettings, { props });
  useMyHatsStore(pinia).hats = hats();
  await screen.findByRole('radio', { name: 'Красная' });
  const section = useHatSectionStore(pinia);

  section.request();

  await vi.waitFor(() => expect(scrollIntoView).toHaveBeenCalledOnce());
  expect(section.pending).toBe(false);
});
