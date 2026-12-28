// The greeting over the lobby on 1 January: when it is owed, that it goes before the other
// prompts, and how it is closed.

import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { effectScope, nextTick, ref } from 'vue';
import { setDecorMotion } from '@voiceroom/ui-kit/decor-motion';
import NewYearLobbyGreeting from '@/features/home/components/NewYearLobbyGreeting.vue';
import { LOBBY_GREETING_STORAGE_PREFIX } from '@/features/home/model/new-year-greeting';
import { useAccountPrompts } from '@/features/home/model/use-account-prompts';
import { useRBetaStore } from '@/features/r-beta/r-beta.store';
import { MET_STORAGE_KEY } from '@/features/room/new-year/midnight.store';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import { stubFetch } from '../fixtures/fetch';
import { authUser } from '../fixtures/users';
import { stubMatchMedia } from '../helpers/match-media';
import { renderWithApp } from '../helpers/render';

const MIDNIGHT = new Date(2027, 0, 1).getTime();
const NOON = new Date(2027, 0, 1, 12);

beforeEach(() => {
  localStorage.clear();
  setActivePinia(createPinia());
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOON);
  stubFetch({});
});

afterEach(() => {
  vi.useRealTimers();
  setDecorMotion(true);
});

function lobby(options: { voice?: boolean; dialog?: boolean } = {}) {
  const voice = ref(options.voice ?? false);
  const dialog = ref(options.dialog ?? false);
  const scope = effectScope();
  const prompts = scope.run(() =>
    useAccountPrompts({
      user: () => authUser({ id: 'me', hasUsedDesktopApp: false, appPromptSeen: false }),
      voiceActive: () => voice.value,
      lobbyDialogOpen: () => dialog.value,
      onToast: vi.fn()
    })
  );
  if (!prompts) throw new Error('the prompts were not created');
  useAppearanceStore().newYearEventActive = true;
  return { prompts, voice, dialog, scope };
}

test('it opens at the first visit on 1 January, before the other prompts, and only once', async () => {
  const first = lobby();
  first.prompts.start();
  await nextTick();
  expect(first.prompts.greetingOpen.value).toBe(true);
  expect(first.prompts.newYearOpen.value).toBe(false);
  expect(first.prompts.appPromptOpen.value).toBe(false);
  first.prompts.closeGreeting();
  await nextTick();
  expect(first.prompts.greetingOpen.value).toBe(false);
  expect(first.prompts.newYearOpen.value).toBe(true);
  first.scope.stop();

  setActivePinia(createPinia());
  const again = lobby();
  again.prompts.start();
  await nextTick();
  expect(again.prompts.greetingOpen.value).toBe(false);
  expect(again.prompts.greetingDue.value).toBe(false);
  again.scope.stop();
});

test.each([
  ['31 December', new Date(2026, 11, 31, 23, 59)],
  ['2 January', new Date(2027, 0, 2, 0, 0)]
])('there is none on %s', async (_day, when) => {
  vi.setSystemTime(when);
  const { prompts, scope } = lobby();
  prompts.start();
  await nextTick();
  expect(prompts.greetingOpen.value).toBe(false);
  scope.stop();
});

test('someone who met midnight in a call here is not greeted again', async () => {
  localStorage.setItem(MET_STORAGE_KEY, String(MIDNIGHT));
  const { prompts, scope } = lobby();
  prompts.start();
  await nextTick();
  expect(prompts.greetingDue.value).toBe(false);
  scope.stop();
});

test('it waits for a call to end and for another lobby dialog to close', async () => {
  const { prompts, voice, dialog, scope } = lobby({ voice: true, dialog: true });
  prompts.start();
  await nextTick();
  expect(prompts.greetingOpen.value).toBe(false);
  voice.value = false;
  await nextTick();
  expect(prompts.greetingOpen.value).toBe(false);
  expect(prompts.appPromptOpen.value).toBe(false);
  dialog.value = false;
  await nextTick();
  expect(prompts.greetingOpen.value).toBe(true);
  expect(localStorage.getItem(`${LOBBY_GREETING_STORAGE_PREFIX}me`)).toBe('1');
  scope.stop();
});

test('a midnight met in the call that made it wait cancels it', async () => {
  const { prompts, voice, scope } = lobby({ voice: true });
  prompts.start();
  localStorage.setItem(MET_STORAGE_KEY, String(MIDNIGHT));
  voice.value = false;
  await nextTick();
  expect(prompts.greetingOpen.value).toBe(false);
  expect(prompts.greetingDue.value).toBe(false);
  scope.stop();
});

test.each([
  ['the button', () => screen.getByRole('button', { name: 'Перейти к комнатам' })],
  ['the close button', () => screen.getByRole('button', { name: 'Закрыть поздравление' })],
  ['Escape', null]
])('the greeting closes by %s', async (_way, target) => {
  vi.useRealTimers();
  const view = await renderWithApp(NewYearLobbyGreeting);
  expect(screen.getByRole('dialog', { name: 'С Новым годом' })).toBeTruthy();
  await expect.poll(() => screen.queryByRole('img', { name: /Огненная Коза/ })).not.toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Перейти к комнатам' }));
  if (target) await userEvent.click(target());
  else await userEvent.keyboard('{Escape}');
  expect(view.emitted('close')).toHaveLength(1);
});

test('with reduced motion there is no video and no snow', async () => {
  vi.useRealTimers();
  stubMatchMedia(['(prefers-reduced-motion: reduce)']);
  await renderWithApp(NewYearLobbyGreeting);
  await expect.poll(() => document.body.querySelector('.fire-goat img')?.getAttribute('src')).toContain('goat-2027');
  expect(document.body.querySelector('.fire-goat video')).toBeNull();
  expect(document.body.querySelector('.new-year-greeting .ui-snowfall')).toBeNull();
});

test('the announcements wait while the VoiceRoom R form is open', async () => {
  const { prompts } = lobby();
  const rBeta = useRBetaStore();
  rBeta.openForm('card');
  prompts.start();
  await nextTick();
  expect(prompts.greetingOpen.value).toBe(false);
  expect(prompts.newYearOpen.value).toBe(false);
  expect(prompts.appPromptOpen.value).toBe(false);
  rBeta.closeForm();
  await nextTick();
  expect(prompts.greetingOpen.value).toBe(true);
});
