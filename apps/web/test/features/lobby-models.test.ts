// The lobby's room list and account prompts.

import { createPinia, setActivePinia } from 'pinia';
import { effectScope, nextTick, ref } from 'vue';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useLobbyRooms } from '../../src/features/home/model/use-lobby-rooms.ts';
import { useAccountPrompts } from '../../src/features/home/model/use-account-prompts.ts';
import type { OwnedRoom } from '../../src/api/auth';
import type { PhoneScreenName } from '@/features/home/model/phone-screens';
import { useHatSectionStore } from '@/entities/hats/hat-section.store';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import { stubFetch } from '../fixtures/fetch.ts';
import { authUser } from '../fixtures/users.ts';

function room(roomId: string, peers: number, name = roomId): OwnedRoom {
  return { roomId, name, createdAt: 1, avatarUrl: null, isStatic: true, relationship: 'owner', peers };
}

beforeEach(() => {
  // An ordinary day: on 1 January the New Year greeting goes before every prompt.
  vi.setSystemTime(new Date(2026, 11, 20, 12));
  setActivePinia(createPinia());
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('the room list loads, names rooms, and counts a leave before the refetch', async () => {
  const onError = vi.fn();
  let answer = [room('a', 2, 'Кухня')];
  stubFetch({ 'GET /api/auth/rooms': () => ({ body: { ok: true, rooms: answer } }) });
  const rooms = useLobbyRooms(onError);

  await rooms.refresh();
  expect(rooms.find('a')?.peers).toBe(2);
  expect(rooms.label('a')).toBe('Кухня');
  expect(rooms.label('missing')).toBe('missing');

  answer = [room('a', 1, 'Кухня')];
  rooms.left('a');
  expect(rooms.find('a')?.peers).toBe(1);
  expect(onError).not.toHaveBeenCalled();
});

test('a failed room fetch empties the list and reports why', async () => {
  const onError = vi.fn();
  stubFetch({ 'GET /api/auth/rooms': { status: 500, body: { ok: false, error: 'boom', code: 'internal' } } });
  const rooms = useLobbyRooms(onError);
  await rooms.refresh();
  expect(rooms.list.value).toEqual([]);
  expect(onError).toHaveBeenCalledOnce();
});

test('the app prompt waits for the other dialogs and a quiet call, and opens once', async () => {
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
  stubFetch({});
  let voiceActive = true;
  let lobbyDialogOpen = false;
  const scope = effectScope();
  const prompts = scope.run(() =>
    useAccountPrompts({
      user: () => authUser({ hasUsedDesktopApp: false, appPromptSeen: false }),
      voiceActive: () => voiceActive,
      lobbyDialogOpen: () => lobbyDialogOpen,
      onToast: vi.fn()
    })
  );
  if (!prompts) throw new Error('the prompts were not created');
  try {
    prompts.loginAlertOpen.value = true;
    prompts.start();
    await nextTick();
    expect(prompts.appPromptOpen.value).toBe(false);

    prompts.loginAlertOpen.value = false;
    await nextTick();
    expect(prompts.appPromptOpen.value).toBe(false);

    voiceActive = false;
    lobbyDialogOpen = true;
    prompts.whatsNewOpen.value = true;
    await nextTick();
    prompts.whatsNewOpen.value = false;
    await nextTick();
    expect(prompts.appPromptOpen.value).toBe(false);

    lobbyDialogOpen = false;
    prompts.loginAlertOpen.value = true;
    await nextTick();
    prompts.loginAlertOpen.value = false;
    await nextTick();
    expect(prompts.appPromptOpen.value).toBe(true);

    prompts.closeAppPrompt();
    await nextTick();
    expect(prompts.appPromptOpen.value).toBe(false);
  } finally {
    scope.stop();
  }
});

test('settings open on a tab, and security opens with what to highlight', () => {
  stubFetch({});
  const scope = effectScope();
  const prompts = scope.run(() =>
    useAccountPrompts({
      user: () => null,
      voiceActive: () => false,
      lobbyDialogOpen: () => false,
      onToast: vi.fn()
    })
  );
  if (!prompts) throw new Error('the prompts were not created');
  try {
    prompts.openSecuritySettings('recovery-codes');
    expect([prompts.settingsOpen.value, prompts.settingsTab.value, prompts.securityHighlight.value]).toEqual([
      true,
      'security',
      'recovery-codes'
    ]);
    prompts.closeSettings();
    expect([prompts.settingsOpen.value, prompts.securityHighlight.value]).toEqual([false, null]);
    prompts.openSettings();
    expect(prompts.settingsTab.value).toBe('profile');
    prompts.openPrivacySettings();
    expect([prompts.settingsOpen.value, prompts.settingsTab.value]).toEqual([true, 'privacy']);
    prompts.closeSettings();
    prompts.openAppearanceSettings();
    expect([prompts.settingsOpen.value, prompts.settingsTab.value]).toEqual([true, 'appearance']);
  } finally {
    scope.stop();
  }
});

test('the event waits for a quiet lobby and an urgent dialog can pause it without dismissing it', () => {
  localStorage.removeItem('voiceroom.eventSeen.new-year-2027');
  stubFetch({});
  const voice = ref(true);
  const lobbyDialog = ref(true);
  const scope = effectScope();
  const prompts = scope.run(() =>
    useAccountPrompts({
      user: () => authUser({ hasUsedDesktopApp: true }),
      voiceActive: () => voice.value,
      lobbyDialogOpen: () => lobbyDialog.value,
      onToast: vi.fn()
    })
  );
  if (!prompts) throw new Error('the prompts were not created');
  try {
    useAppearanceStore().newYearEventActive = true;
    prompts.start();
    expect(prompts.newYearOpen.value).toBe(false);
    voice.value = false;
    expect(prompts.newYearOpen.value).toBe(false);
    lobbyDialog.value = false;
    expect(prompts.newYearOpen.value).toBe(true);
    prompts.loginAlertOpen.value = true;
    expect(prompts.newYearOpen.value).toBe(false);
    prompts.loginAlertOpen.value = false;
    expect(prompts.newYearOpen.value).toBe(true);
    prompts.closeNewYear();
    expect(prompts.newYearOpen.value).toBe(false);
  } finally {
    scope.stop();
  }
});

test('portrait account shortcuts target their corresponding screens while desktop settings still use tabs', async () => {
  const scope = effectScope();
  const open = vi.fn<(name: PhoneScreenName) => void>();
  const portrait = ref(true);
  const prompts = scope.run(() =>
    useAccountPrompts({
      user: () => authUser(),
      voiceActive: () => false,
      lobbyDialogOpen: () => false,
      phoneSettings: { active: () => portrait.value, open, busy: () => false },
      onToast: vi.fn()
    })
  );
  if (!prompts) throw new Error('the prompts were not created');
  try {
    prompts.openSettings();
    prompts.openSettings('profile');
    prompts.openSettings('notifications');
    prompts.openAppearanceSettings();
    prompts.openPrivacySettings();
    prompts.openSecuritySettings('recovery-codes');
    expect(prompts.securityHighlight.value).toBe('recovery-codes');
    prompts.openSecuritySettings('password');
    useHatSectionStore().request();
    await nextTick();
    expect(open.mock.calls).toEqual([
      ['settings'],
      ['profile'],
      ['notifications'],
      ['appearance'],
      ['privacy'],
      ['security'],
      ['password'],
      ['hats']
    ]);
    expect(prompts.settingsOpen.value).toBe(false);
    expect(useHatSectionStore().pending).toBe(false);

    portrait.value = false;
    prompts.openSettings('notifications');
    expect(prompts.settingsOpen.value).toBe(true);
    expect(prompts.settingsTab.value).toBe('notifications');
  } finally {
    scope.stop();
  }
});
