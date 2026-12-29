import { createPinia, setActivePinia } from 'pinia';
import { computed } from 'vue';
import { beforeEach, expect, test, vi } from 'vitest';
import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { english, french, russian } from '../../../src/shared/i18n/catalog';
import { LOCALE_STORAGE_KEY, t, useLocaleStore } from '../../../src/shared/i18n';
import { formatNumber } from '../../../src/shared/i18n';
import { currentErrorMessage, useLocalizedText } from '../../../src/shared/i18n/localized-text';
import { ApiError } from '../../../src/api/client';
import { errorText } from '../../../src/api/error-texts';
import { t as runtimeTranslation } from '../../../src/shared/i18n/runtime.ts';
import { NOISE_MODES } from '@voiceroom/call/engine/core/config';
import { dayMonth, timeAgo } from '../../../src/shared/utils/date-format';
import { formatTypingLabel } from '../../../src/shared/chat/typing';
import { displayNameOf } from '../../../src/shared/utils/display-name';
import { CALL_FEEDBACK_TAG_LABELS } from '../../../src/shared/i18n/feedback-labels';
import { buildNotificationPayload, type NotificationDmMessageEvent } from '../../../src/shared/notifications/router';
import LanguageControl from '../../../src/shared/i18n/LanguageControl.vue';
import { stubOverlayDom } from '../../helpers/overlay-dom';
import { renderWithApp } from '../../helpers/render';

stubOverlayDom();

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
  delete window.voiceRoomLocale;
  vi.restoreAllMocks();
});

test('first use selects a supported browser preference and saved choice wins', async () => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['de-DE', 'fr-CA']);
  const locale = useLocaleStore();
  await locale.init();
  expect(locale.ready).toBe(true);
  expect(locale.current).toBe('fr');
  expect(document.documentElement.lang).toBe('fr');
  expect(t('Назад')).toBe('Retour');
  expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('fr');
  await locale.select('en');
  expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');
  await locale.init();
  expect(locale.current).toBe('en');
  expect(t('Назад')).toBe('Back');
  locale.stop();
});

test('unsupported preferences use Russian and translations follow selection', async () => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['de-DE']);
  const locale = useLocaleStore();
  await locale.init();
  expect(locale.current).toBe('ru');
  expect(t('Назад')).toBe('Назад');
  const selecting = locale.select('en');
  expect(locale.current).toBe('ru');
  expect(t('Назад')).toBe('Назад');
  await selecting;
  expect(t('Назад')).toBe('Back');
  await locale.select('fr');
  expect(t('Назад')).toBe('Retour');
  locale.stop();
});

test('same-profile storage updates apply the saved client language', async () => {
  const locale = useLocaleStore();
  await locale.init();
  localStorage.setItem(LOCALE_STORAGE_KEY, 'fr');
  window.dispatchEvent(new StorageEvent('storage', { key: LOCALE_STORAGE_KEY, newValue: 'fr' }));
  await vi.waitFor(() => expect(locale.current).toBe('fr'));
  locale.stop();
});

test('a denied browser store keeps a working choice and reports failed persistence', async () => {
  const locale = useLocaleStore();
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('denied');
  });
  await locale.select('fr');
  expect(locale.current).toBe('fr');
  expect(locale.saveFailed).toBe(true);
});

test('desktop authority is separate from browser storage and newer pushes beat initial read', async () => {
  localStorage.setItem(LOCALE_STORAGE_KEY, 'ru');
  const listeners: Array<(value: unknown) => void> = [];
  let finish: (value: unknown) => void = () => {};
  window.voiceRoomLocale = {
    get: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    set: async (value) => value,
    subscribe: (listener) => {
      listeners.push(listener);
      return () => {};
    }
  };
  const locale = useLocaleStore();
  const initialized = locale.init();
  listeners[0]?.('fr');
  finish('en');
  await initialized;
  expect(locale.ready).toBe(true);
  expect(locale.current).toBe('fr');
  expect(document.documentElement.lang).toBe('fr');
  expect(t('Назад')).toBe('Retour');
  await locale.select('en');
  expect(locale.current).toBe('en');
  expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('ru');
  locale.stop();
});

test('language control is usable without an account and labels react to its selection', async () => {
  await renderWithApp(LanguageControl);
  await userEvent.click(screen.getByRole('combobox', { name: 'Язык' }));
  await userEvent.click(await screen.findByRole('option', { name: 'English' }));
  expect(await screen.findByRole('combobox', { name: 'Language' })).toBeTruthy();
  await userEvent.click(screen.getByRole('combobox', { name: 'Language' }));
  await userEvent.click(await screen.findByRole('option', { name: 'Français' }));
  expect(await screen.findByRole('combobox', { name: 'Langue' })).toBeTruthy();
});

test('a stale desktop save response cannot overwrite a newer selection', async () => {
  const completions: Array<(value: unknown) => void> = [];
  window.voiceRoomLocale = {
    get: async () => 'ru',
    set: () =>
      new Promise((resolve) => {
        completions.push(resolve);
      }),
    subscribe: () => () => {}
  };
  const locale = useLocaleStore();
  const older = locale.select('fr');
  const newer = locale.select('en');
  completions[1]?.('en');
  await newer;
  completions[0]?.('fr');
  await older;
  expect(locale.current).toBe('en');
});

test('Russian, English and French dictionaries cover the same message keys and placeholders', () => {
  expect(Object.keys(french).sort()).toEqual(Object.keys(english).sort());
  const russianOverrides = new Map(Object.entries(russian));
  const frenchTranslations = new Map(Object.entries(french));
  for (const key of russianOverrides.keys()) expect(Object.hasOwn(english, key)).toBe(true);
  for (const [key, englishText] of Object.entries(english)) {
    const expected = (key.match(/\{p\d+\}/g) ?? []).sort();
    for (const translation of [russianOverrides.get(key) ?? key, englishText, frenchTranslations.get(key) ?? '']) {
      expect(translation.trim(), key).not.toBe('');
      expect((translation.match(/\{p\d+\}/g) ?? []).sort(), key).toEqual(expected);
    }
  }
});

test('interpolated user content is never interpreted as another template field', async () => {
  await useLocaleStore().select('en');
  expect(t('{p0}. Причина: {p1}', { p0: 'Alice {p1} <b>', p1: 'example' })).toBe('Alice {p1} <b>. Reason: example');
});

test('active app error copy follows locale by code while unknown server text stays unchanged', async () => {
  const locale = useLocaleStore();
  const error = useLocalizedText();
  const failure = new ApiError('original Russian failure', 401, { code: 'authentication_required' });
  error.value = () => currentErrorMessage(failure);
  expect(error.value).toBe('Требуется вход');
  await locale.select('en');
  expect(error.value).toBe('Sign in required');
  await locale.select('fr');
  expect(error.value).toBe(french['Требуется вход']);
  error.value = () => currentErrorMessage(new Error('Unchanged server-provided reason'));
  await locale.select('ru');
  expect(error.value).toBe('Unchanged server-provided reason');
});

test('setup metadata, dates, counts and typing wording recompute after selection', async () => {
  const locale = useLocaleStore();
  const at = Date.UTC(2026, 9, 15, 12);
  await locale.select('en');
  expect(NOISE_MODES.off.label).toBe(english['Выкл']);
  expect(CALL_FEEDBACK_TAG_LABELS.sound).toBe('Clear audio');
  expect(dayMonth(at)).toBe('October 15');
  expect(timeAgo(at - 86_400_000, at)).toBe('1 day ago');
  expect(formatTypingLabel([{ name: 'Alice', activity: 'typing' }])).toBe('Alice is typing…');
  await locale.select('fr');
  expect(NOISE_MODES.off.label).toBe(french['Выкл']);
  expect(CALL_FEEDBACK_TAG_LABELS.sound).toBe('Son clair');
  expect(dayMonth(at)).toBe('15 octobre');
  expect(formatNumber(1234.5)).toBe(new Intl.NumberFormat('fr').format(1234.5));
  expect(formatTypingLabel([{ name: 'Alice', activity: 'typing' }])).toBe('Alice écrit…');
});

test('only a semantic deleted-account identity is translated, never a user display name', async () => {
  const locale = useLocaleStore();
  await locale.select('fr');
  expect(displayNameOf({ login: 'deleted-a1', displayName: 'Удалённый аккаунт' })).toBe('Compte supprimé');
  expect(displayNameOf({ login: 'alice', displayName: 'Удалённый аккаунт' })).toBe('Удалённый аккаунт');
});

test('foreground invitation copy uses metadata while ordinary user bodies remain unchanged', async () => {
  const event: NotificationDmMessageEvent = {
    type: 'notification.dm.message',
    payload: {
      dedupeKey: 'dm:invite',
      peer: { id: 'alice', displayName: 'Алиса', login: 'alice' },
      message: {
        id: 'invite',
        createdAt: 1,
        body: 'legacy Russian system invitation',
        invite: { roomId: 'room', roomName: 'Кухня {p1} 🎧', status: 'pending', expiresAt: null }
      }
    }
  };
  await useLocaleStore().select('en');
  expect(buildNotificationPayload(event)?.body).toBe('Invitation to room “Кухня {p1} 🎧”');
  await useLocaleStore().select('fr');
  const privatePayload = buildNotificationPayload(event, { privateNotifications: true });
  expect(privatePayload?.body).toBe(french['Откройте VoiceRoom, чтобы посмотреть уведомление.']);
  expect(privatePayload?.body).not.toContain('Кухня');
  const { invite: _invite, ...ordinary } = event.payload.message;
  const userBody = 'Приглашение в комнату «Кухня»';
  expect(
    buildNotificationPayload({ ...event, payload: { ...event.payload, message: { ...ordinary, body: userBody } } })
      ?.body
  ).toBe(userBody);
});

test('Node-compatible API translation runtime tracks the browser locale reactively', async () => {
  const locale = useLocaleStore();
  const message = computed(() => errorText('authentication_required'));
  const interpolated = computed(() => runtimeTranslation('{p0}. Причина: {p1}', { p0: 'Alice {p1}', p1: 1234 }));
  expect(message.value).toBe('Требуется вход');
  await locale.select('en');
  expect(message.value).toBe('Sign in required');
  expect(interpolated.value).toBe('Alice {p1}. Reason: 1,234');
  await locale.select('fr');
  expect(message.value).toBe(french['Требуется вход']);
  expect(interpolated.value).toContain(new Intl.NumberFormat('fr').format(1234));
});

test('page reload and software update have distinct translated button actions', async () => {
  const locale = useLocaleStore();
  expect(t('Обновить страницу')).toBe('Обновить');
  await locale.select('en');
  expect(t('Обновить страницу')).toBe('Reload');
  expect(t('Обновить')).toBe('Update');
  await locale.select('fr');
  expect(t('Обновить страницу')).toBe('Actualiser');
  expect(t('Обновить')).toBe('Mettre à jour');
});

test('a silent desktop bridge falls back after one second and still accepts a later push', async () => {
  vi.useFakeTimers();
  localStorage.setItem(LOCALE_STORAGE_KEY, 'ru');
  let push: (value: string) => void = () => {};
  window.voiceRoomLocale = {
    get: () => new Promise(() => {}),
    set: async (value) => value,
    subscribe(listener) {
      push = listener;
      return () => {};
    }
  };
  const locale = useLocaleStore();
  try {
    const initialized = locale.init();
    await vi.advanceTimersByTimeAsync(999);
    expect(locale.ready).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await initialized;
    expect(locale.ready).toBe(true);
    push('fr');
    await vi.waitFor(() => expect(t('Назад')).toBe('Retour'));
  } finally {
    locale.stop();
    vi.useRealTimers();
  }
});
