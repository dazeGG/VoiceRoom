// The guest hat try-on: what a guest's own tile wears, what is kept across the registration
// reload, and the claim once the account is back in the room.

import { render, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { defineComponent, nextTick } from 'vue';
import type { MyHats } from '@voiceroom/shared/contracts/hats';
import { state as roomClientState } from '@voiceroom/call/engine/core/room-runtime.store';
import { PENDING_GUEST_HAT_KEY, useGuestTryOnStore } from '@/entities/hats/guest-try-on.store';
import { useHatHint } from '@/entities/hats/hat-hint';
import { useHatSectionStore } from '@/entities/hats/hat-section.store';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import { useGuestHatClaim } from '@/entities/hats/use-guest-hat-claim';
import { useSessionStore } from '@/features/auth/session.store';
import AuthDialog from '@/features/auth/AuthDialog.vue';
import LeaveScreen from '@/features/room/components/LeaveScreen.vue';
import { useLeaveScreenStore } from '@/features/room/leave-screen.store';
import RoomCtaSlot from '@/features/room/components/RoomCtaSlot.vue';
import GuestTryOn from '@/features/room/components/GuestTryOn.vue';
import { installFakeWebSocket } from '../fixtures/fake-websocket';
import { stubFetch } from '../fixtures/fetch';
import { authUser } from '../fixtures/users';
import { renderWithApp } from '../helpers/render';

function myHats(overrides: Partial<MyHats> = {}): MyHats {
  return {
    season: true,
    worn: 'santa',
    heart: null,
    earned: [],
    progress: { antlersMinutes: 0, antlersGoalMinutes: 600 },
    ...overrides
  };
}

function guestInSeason() {
  vi.stubEnv('VITE_NEW_YEAR_FORCE', '1');
  const session = useSessionStore();
  session.loaded = true;
  return useGuestTryOnStore();
}

beforeEach(() => {
  // An ordinary day of the season: around midnight the offer differs (guest-night.test.ts).
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 20));
  localStorage.clear();
  setActivePinia(createPinia());
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  roomClientState.joined = false;
});

test('a guest in the season sees the ghost hat, and the tried hat only while the popover is open', () => {
  const tryOn = guestInSeason();

  expect(tryOn.available).toBe(true);
  expect(tryOn.tileHat).toBe('ghost');
  tryOn.openTryOn();
  expect(tryOn.tileHat).toBe('santa');
  tryOn.pick('antlers');
  expect(tryOn.tileHat).toBe('antlers');
  tryOn.setOpen(false);
  expect(tryOn.tileHat).toBe('ghost');
  expect(tryOn.lastTried).toBe('antlers');
});

test('nothing festive is offered to a guest out of the season or to an account', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 6, 1));
  const session = useSessionStore();
  session.loaded = true;
  const tryOn = useGuestTryOnStore();

  expect(tryOn.available).toBe(false);
  tryOn.openTryOn();
  expect(tryOn.open).toBe(false);

  // The season is a clock, not reactive state: a new store reads it afresh.
  vi.setSystemTime(new Date(2026, 11, 20));
  setActivePinia(createPinia());
  const inSeason = useGuestTryOnStore();
  const inSeasonSession = useSessionStore();
  inSeasonSession.loaded = true;
  expect(inSeason.available).toBe(true);
  inSeasonSession.user = authUser();
  expect(inSeason.available).toBe(false);
});

test('a guest’s hat hint offers «Примерить шапку» once the room page installs the try-on', () => {
  const tryOn = guestInSeason();
  const { hatHint, hatAction } = useHatHint();
  expect(hatHint('party')?.actionLabel).toBeUndefined();

  const uninstall = tryOn.install();
  expect(hatHint('party')?.actionLabel).toBe('Примерить шапку');
  hatAction();
  expect(tryOn.open).toBe(true);

  uninstall();
  expect(useHatSectionStore().guestTryOn).toBeNull();
});

test('«Создать аккаунт и надеть» keeps only the chosen hat and opens the registration', async () => {
  const handler = vi.fn();
  const view = await renderWithApp(GuestTryOn, { props: { name: 'Гоша' } });
  const tryOn = useGuestTryOnStore(view.pinia);
  vi.stubEnv('VITE_NEW_YEAR_FORCE', '1');
  useSessionStore(view.pinia).loaded = true;
  tryOn.setRegisterHandler(handler);

  await userEvent.click(screen.getByRole('button', { name: 'Примерить шапку' }));
  expect(screen.getByRole('radiogroup', { name: 'Шапка' })).toBeTruthy();
  expect(screen.getAllByRole('radio')).toHaveLength(5);
  await userEvent.click(screen.getByRole('radio', { name: 'Рожки с гирляндой' }));
  expect(screen.getByText('За 10 часов в голосе. Пока наденется Красная.')).toBeTruthy();
  expect(tryOn.tileHat).toBe('antlers');

  await userEvent.click(screen.getByRole('button', { name: 'Создать аккаунт и надеть' }));
  expect(handler).toHaveBeenCalledOnce();
  expect(tryOn.open).toBe(false);
  expect(tryOn.pending).toBe('antlers');
  expect(JSON.parse(localStorage.getItem(PENDING_GUEST_HAT_KEY) ?? '{}')).toMatchObject({ hat: 'antlers' });
});

test('the chosen hat survives a reload for a while, and is dropped when stale or unknown', () => {
  localStorage.setItem(PENDING_GUEST_HAT_KEY, JSON.stringify({ hat: 'knit', at: Date.now() }));
  setActivePinia(createPinia());
  expect(useGuestTryOnStore().pending).toBe('knit');

  localStorage.setItem(PENDING_GUEST_HAT_KEY, JSON.stringify({ hat: 'knit', at: Date.now() - 3_600_000 }));
  setActivePinia(createPinia());
  expect(useGuestTryOnStore().pending).toBeNull();
  expect(localStorage.getItem(PENDING_GUEST_HAT_KEY)).toBeNull();

  localStorage.setItem(PENDING_GUEST_HAT_KEY, JSON.stringify({ hat: 'cowboy', at: Date.now() }));
  setActivePinia(createPinia());
  expect(useGuestTryOnStore().pending).toBeNull();
});

test('back in the room signed in, the stored hat is claimed once and forgotten', async () => {
  installFakeWebSocket();
  localStorage.setItem(PENDING_GUEST_HAT_KEY, JSON.stringify({ hat: 'party', at: Date.now() }));
  const claimed = myHats({ worn: 'party' });
  const { calls } = stubFetch({ 'POST /api/hats/claim': { body: { ok: true, hats: claimed } } });
  const Harness = defineComponent({
    setup() {
      useGuestHatClaim();
      return () => null;
    }
  });
  const view = await renderWithApp(Harness);
  const session = useSessionStore(view.pinia);
  session.loaded = true;
  roomClientState.joined = true;
  await Promise.resolve();
  expect(calls).toHaveLength(0);

  session.user = authUser();
  await expect.poll(() => calls.length).toBe(1);
  expect(calls[0]).toMatchObject({ method: 'POST', body: { hat: 'party' } });
  await expect.poll(() => useMyHatsStore(view.pinia).hats?.worn).toBe('party');
  expect(localStorage.getItem(PENDING_GUEST_HAT_KEY)).toBeNull();

  roomClientState.joined = false;
  roomClientState.joined = true;
  await Promise.resolve();
  expect(calls).toHaveLength(1);
});

test('rendering the try-on pill alone does not open anything', async () => {
  const view = render(GuestTryOn, { props: { name: 'Гоша' }, global: { plugins: [createPinia()] } });
  expect(view.queryByRole('radiogroup')).toBeNull();
});

test('the leave screen shows the hat a guest tried on as a picture, and nothing for one who tried none', async () => {
  vi.stubEnv('VITE_NEW_YEAR_FORCE', '1');
  const view = await renderWithApp(LeaveScreen);
  useSessionStore(view.pinia).loaded = true;
  const leaveScreen = useLeaveScreenStore(view.pinia);
  leaveScreen.openLeaveScreen({ roomId: 'kitchen', isStatic: false, guest: true });
  await nextTick();
  expect(document.body.querySelector('.leave-screen .ui-avatar-hat')).toBeNull();

  useGuestTryOnStore(view.pinia).pick('knit');
  await nextTick();
  const hat = document.body.querySelector('.leave-screen .ui-avatar-hat');
  expect(hat?.getAttribute('data-hat')).toBe('knit');
  expect(hat?.classList.contains('ui-avatar-hat--still')).toBe(true);
  expect(screen.getByText(/И шапка, которую вы примерили/)).toBeTruthy();
});

test('in the season a guest in a call is offered the hat, not the plain account promise', async () => {
  vi.stubEnv('VITE_NEW_YEAR_FORCE', '1');
  roomClientState.joined = true;
  const view = await renderWithApp(RoomCtaSlot);
  useSessionStore(view.pinia).loaded = true;
  await nextTick();

  expect(screen.getByText('Наденьте новогоднюю шапку')).toBeTruthy();
  expect(screen.getByText('С аккаунтом её увидят все в звонке')).toBeTruthy();
  expect(screen.queryByText('Заберите этот звонок с собой')).toBeNull();
});

test('out of the season the old account promise stays', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 6, 1));
  roomClientState.joined = true;
  const view = await renderWithApp(RoomCtaSlot);
  useSessionStore(view.pinia).loaded = true;
  await nextTick();

  expect(screen.queryByText('Наденьте новогоднюю шапку')).toBeNull();
  expect(screen.getByText(/Заберите этот звонок с собой|Сохраните эту комнату за собой/)).toBeTruthy();
});

test('the registration dialog shows the hat line instead of the kicker for a guest wearing a hat', async () => {
  await renderWithApp(AuthDialog, {
    props: {
      mode: 'register',
      hatPreview: { hat: 'santa', name: 'Гоша', line: 'Красная шапка наденется, когда вы вернётесь в звонок.' }
    }
  });
  expect(screen.getByText('Красная шапка наденется, когда вы вернётесь в звонок.')).toBeTruthy();
  expect(screen.queryByText('Ваши комнаты всегда рядом')).toBeNull();
});
