// What the card on someone else's hat says, and where its link goes.

import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, expect, test, vi } from 'vitest';
import { useHatHint } from '@/entities/hats/hat-hint';
import { useHatSectionStore } from '@/entities/hats/hat-section.store';
import { useSessionStore } from '@/features/auth/session.store';
import { authUser } from '../fixtures/users';

beforeEach(() => {
  setActivePinia(createPinia());
});

test('every hat tells its name and how it is earned', () => {
  const { hatHint } = useHatHint();
  expect(hatHint('santa')).toMatchObject({ label: 'Красная', rule: 'Бесплатная' });
  expect(hatHint('knit')).toMatchObject({ label: 'Вязаная', rule: 'Бесплатная' });
  expect(hatHint('party')).toMatchObject({ label: 'Компания', rule: 'За звонок втроём' });
  expect(hatHint('antlers')).toMatchObject({
    label: 'Рожки с гирляндой',
    rule: 'За 10 часов в голосе с 15 декабря'
  });
  expect(hatHint('midnight')).toMatchObject({ label: 'Новогодняя ночь', rule: 'Зайти в голос 1 января до 8:00' });
  expect(hatHint(null)).toBeUndefined();
});

test('an account is offered its own hat section', () => {
  useSessionStore().user = authUser();
  const section = useHatSectionStore();
  const { hatHint, hatAction } = useHatHint();

  expect(hatHint('party')?.actionLabel).toBe('Выбрать свою шапку');
  hatAction();
  expect(section.pending).toBe(true);
});

test('a guest gets no link until the try-on is registered, then «Примерить шапку»', () => {
  const section = useHatSectionStore();
  const { hatHint, hatAction } = useHatHint();

  expect(hatHint('party')?.actionLabel).toBeUndefined();
  hatAction();
  expect(section.pending).toBe(false);

  const tryOn = vi.fn();
  section.setGuestTryOn(tryOn);
  expect(hatHint('party')?.actionLabel).toBe('Примерить шапку');
  hatAction();
  expect(tryOn).toHaveBeenCalledOnce();
  expect(section.pending).toBe(false);
});
