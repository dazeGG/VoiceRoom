import { createPinia, setActivePinia } from 'pinia';
import { expect, test, vi } from 'vitest';
import { t, useLocaleStore } from '@/shared/i18n';

const englishLoaded = vi.hoisted(() => vi.fn());
const frenchLoaded = vi.hoisted(() => vi.fn());

vi.mock('@/shared/i18n/catalog-en.ts', async (original) => {
  englishLoaded();
  return original();
});
vi.mock('@/shared/i18n/catalog-fr.ts', async (original) => {
  frenchLoaded();
  return original();
});

test('Russian startup loads neither foreign catalogue, then selection loads only its messages', async () => {
  setActivePinia(createPinia());
  const bridge = {
    get: async () => 'ru',
    set: async (value: string) => value,
    subscribe: () => () => {}
  };
  vi.stubGlobal('voiceRoomLocale', bridge);
  const locale = useLocaleStore();
  await locale.init();
  expect(t('Назад')).toBe('Назад');
  expect(englishLoaded).not.toHaveBeenCalled();
  expect(frenchLoaded).not.toHaveBeenCalled();

  const selecting = locale.select('en');
  expect(t('Назад')).toBe('Назад');
  await selecting;
  expect(t('Назад')).toBe('Back');
  expect(englishLoaded).toHaveBeenCalledOnce();
  expect(frenchLoaded).not.toHaveBeenCalled();
  locale.stop();
});
