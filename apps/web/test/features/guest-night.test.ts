// What a guest is offered around midnight: the lure of 31 December, the night until 8:00, the one
// prompt after midnight, its dismissal, and the hat that waits for the claim.

import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { defineComponent, h, nextTick, onBeforeUnmount, onMounted } from 'vue';
import { state as roomClientState } from '@voiceroom/call/engine/core/room-runtime.store';
import { createInitialRoomState } from '@voiceroom/call/engine/model/room-state';
import { guestHatDialogLine, guestHatHow } from '@/entities/hats/guest-hat-copy';
import { guestNightStage } from '@/entities/hats/guest-night';
import { PENDING_GUEST_HAT_KEY, useGuestTryOnStore } from '@/entities/hats/guest-try-on.store';
import { useHatHint } from '@/entities/hats/hat-hint';
import { useSessionStore } from '@/features/auth/session.store';
import LeaveScreen from '@/features/room/components/LeaveScreen.vue';
import ParticipantTile from '@/features/room/components/ParticipantTile.vue';
import RoomCtaSlot from '@/features/room/components/RoomCtaSlot.vue';
import { useLeaveScreenStore } from '@/features/room/leave-screen.store';
import { useMidnightStore } from '@/features/room/new-year/midnight.store';
import { participant } from '../fixtures/participant';
import { renderWithApp } from '../helpers/render';

const second = 1000;
const minute = 60 * second;
const hour = 60 * minute;
const MIDNIGHT = new Date(2027, 0, 1).getTime();
const at = (offset: number) => new Date(MIDNIGHT + offset);

const BEFORE_TITLE = 'Успейте за шапкой «Новогодняя ночь»';
const NIGHT_TITLE = 'Шапка «Новогодняя ночь» ждёт';
const RED_TITLE = 'Наденьте новогоднюю шапку';

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
  Object.assign(roomClientState, createInitialRoomState());
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const ownHat = () => document.body.querySelector('.participant .ui-avatar-hat')?.getAttribute('data-hat') ?? null;
const cardHat = () => document.body.querySelector('.room-cta-slot .ui-avatar-hat')?.getAttribute('data-hat') ?? null;
const card = () => screen.queryByRole('complementary', { name: 'Создать аккаунт' });
const button = (name: string) => screen.queryByRole('button', { name });

/** The room page as a guest sees it: their own tile and the slot over the dock. */
async function room(when: Date, options: { joined?: boolean } = {}) {
  vi.setSystemTime(when);
  const self = participant({ id: 'me', isLocal: true, name: 'Гоша' });
  roomClientState.roomId = 'room';
  roomClientState.self = self;
  roomClientState.joined = options.joined ?? true;
  const Room = defineComponent({
    setup() {
      const midnight = useMidnightStore();
      const tryOn = useGuestTryOnStore();
      let stop: Array<() => void> = [];
      onMounted(() => (stop = [tryOn.install(), midnight.install()]));
      onBeforeUnmount(() => stop.forEach((uninstall) => uninstall()));
      return () => [h(ParticipantTile, { participant: self, variant: 'grid' }), h(RoomCtaSlot)];
    }
  });
  setActivePinia(createPinia());
  const view = await renderWithApp(Room);
  useSessionStore(view.pinia).loaded = true;
  await nextTick();
  return { view, tryOn: useGuestTryOnStore(view.pinia), midnight: useMidnightStore(view.pinia) };
}

const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

test('the night stage follows the local clock: 31 December, then midnight to 8:00', () => {
  expect(guestNightStage(at(-24 * hour - 1))).toBeNull();
  expect(guestNightStage(at(-24 * hour))).toBe('before');
  expect(guestNightStage(at(-1))).toBe('before');
  expect(guestNightStage(at(0))).toBe('night');
  expect(guestNightStage(at(8 * hour - 1))).toBe('night');
  expect(guestNightStage(at(8 * hour))).toBeNull();
});

test('the popover and dialog lines are honest about when the midnight hat goes on', () => {
  expect(guestHatHow('midnight', 1, 'before')).toBe('Зайти в голос 1 января до 8:00. Пока наденется Красная.');
  expect(guestHatHow('midnight', 1, 'night')).toBe('Вы уже в голосе: с аккаунтом она сразу ваша.');
  expect(guestHatDialogLine('midnight', 1, 'before')).toContain('Пока наденется Красная.');
  expect(guestHatDialogLine('midnight', 1, 'night')).toBe(
    'Шапка «Новогодняя ночь» наденется, когда вы вернётесь в звонок.'
  );
});

test('before 31 December the card and the ghost are the usual ones', async () => {
  await room(at(-24 * hour - minute));
  expect(screen.getByText(RED_TITLE)).toBeTruthy();
  expect(screen.getByText('С аккаунтом её увидят все в звонке')).toBeTruthy();
  expect(ownHat()).toBe('ghost');
  expect(cardHat()).toBe('ghost');
});

test('on 31 December the card lures with the midnight hat, and registering from it carries that hat', async () => {
  const { tryOn } = await room(at(-10 * hour));
  expect(screen.getByText(BEFORE_TITLE)).toBeTruthy();
  expect(
    screen.getByText('Её дают за голос 1 января до 8:00. Гостям не достанется — создайте аккаунт заранее.')
  ).toBeTruthy();
  expect(cardHat()).toBe('ghost-midnight');
  expect(ownHat()).toBe('ghost-midnight');

  await user().click(screen.getByRole('button', { name: 'Создать аккаунт' }));
  expect(tryOn.pending).toBe('midnight');
  // It cannot be granted yet, so the dialog says the red one goes on for now.
  expect(screen.getByText('Пока наденется Красная. «Новогодняя ночь» — за голос 1 января до 8:00.')).toBeTruthy();
});

test('the try-on opens on the midnight hat unless the guest picked another', async () => {
  const { tryOn } = await room(at(-hour));
  tryOn.openTryOn();
  expect(tryOn.hat).toBe('midnight');
  tryOn.pick('knit');
  tryOn.setOpen(false);
  tryOn.openTryOn();
  expect(tryOn.hat).toBe('knit');
});

test('at midnight the card gives way to the night offer, the only prompt on the screen', async () => {
  const { midnight, tryOn } = await room(at(-12 * second));
  expect(card()).not.toBeNull();
  // The countdown and the greeting have the screen to themselves.
  await pass(3 * second);
  expect(midnight.phase).toBe('count');
  expect(card()).toBeNull();
  await pass(10 * second);
  expect(midnight.phase).toBe('greeting');
  expect(card()).toBeNull();
  midnight.collapse();
  await nextTick();
  expect(midnight.guestOffer).toBe(true);
  expect(screen.getByText(NIGHT_TITLE)).toBeTruthy();
  expect(screen.getByText('Создайте аккаунт и вернитесь в звонок до 8:00.')).toBeTruthy();
  expect(cardHat()).toBe('midnight');
  expect(document.body.querySelector('.room-cta-slot--reserve')).not.toBeNull();
  expect(ownHat()).toBeNull();
  expect(button('Примерить шапку')).toBeNull();
  expect(useHatHint().hatHint('party')?.actionLabel).toBeUndefined();

  await user().click(screen.getByRole('button', { name: 'Скрыть до следующего захода' }));
  expect(midnight.guestOffer).toBe(false);
  expect(card()).toBeNull();
  expect(ownHat()).toBe('ghost-midnight');
  expect(button('Примерить шапку')).not.toBeNull();
  expect(tryOn.promptUp).toBe(false);
  await pass(hour);
  expect(card()).toBeNull();
});

test('a card closed on 31 December comes back once after midnight', async () => {
  const { midnight } = await room(at(-hour));
  await user().click(screen.getByRole('button', { name: 'Скрыть до следующего захода' }));
  expect(card()).toBeNull();
  await pass(hour + 30 * second);
  midnight.collapse();
  await nextTick();
  expect(screen.getByText(NIGHT_TITLE)).toBeTruthy();
  await user().click(screen.getByRole('button', { name: 'Скрыть до следующего захода' }));
  expect(card()).toBeNull();
  await pass(hour);
  expect(card()).toBeNull();
});

test('a guest who joins in the night gets the offer until 8:00, then the red hat card', async () => {
  await room(at(8 * hour - minute));
  expect(screen.getByText(NIGHT_TITLE)).toBeTruthy();
  await pass(2 * minute);
  expect(screen.queryByText(NIGHT_TITLE)).toBeNull();
  expect(screen.getByText(RED_TITLE)).toBeTruthy();
});

test('after 8:00 the day card promises the red hat and keeps it for the registration', async () => {
  const { tryOn, midnight } = await room(at(9 * hour));
  await pass(8 * second);
  expect(midnight.reason).toBe('day');
  expect(screen.getByText(RED_TITLE)).toBeTruthy();
  expect(screen.getByText('Красная наденется сразу после регистрации.')).toBeTruthy();
  await user().click(screen.getByRole('button', { name: 'Создать аккаунт' }));
  expect(tryOn.pending).toBe('santa');
});

test('the midnight hat chosen around the night waits until 8:00, others for half an hour', () => {
  const stored = (hat: string, when: Date) => {
    localStorage.setItem(PENDING_GUEST_HAT_KEY, JSON.stringify({ hat, at: when.getTime() }));
  };
  const pendingAt = (when: Date) => {
    vi.setSystemTime(when);
    setActivePinia(createPinia());
    return useGuestTryOnStore().pending;
  };

  stored('midnight', at(-hour));
  expect(pendingAt(at(8 * hour - second))).toBe('midnight');
  expect(pendingAt(at(8 * hour))).toBeNull();

  stored('midnight', at(8 * hour - 10 * minute));
  expect(pendingAt(at(8 * hour + 19 * minute))).toBe('midnight');
  expect(pendingAt(at(8 * hour + 20 * minute))).toBeNull();

  stored('midnight', at(-10 * 24 * hour));
  expect(pendingAt(at(-10 * 24 * hour + 30 * minute))).toBeNull();

  stored('knit', at(hour));
  expect(pendingAt(at(hour + 30 * minute))).toBeNull();
});

test('a guest leaving in the night is offered the hat, and it is kept for their return', async () => {
  const { tryOn, view } = await room(at(2 * hour), { joined: false });
  view.unmount();
  const leave = await renderWithApp(LeaveScreen);
  useSessionStore(leave.pinia).loaded = true;
  useLeaveScreenStore(leave.pinia).openLeaveScreen({ roomId: 'kitchen', isStatic: false, guest: true });
  await nextTick();
  expect(screen.getByText('Шапка «Новогодняя ночь» ждёт до 8:00: создайте аккаунт и вернитесь в звонок.')).toBeTruthy();
  expect(document.body.querySelector('.leave-screen .ui-avatar-hat')?.getAttribute('data-hat')).toBe('midnight');

  await user().click(screen.getByRole('button', { name: 'Создать аккаунт' }));
  expect(useGuestTryOnStore(leave.pinia).pending).toBe('midnight');
  expect(tryOn.night).toBe('night');
  expect(screen.getByText('Шапка «Новогодняя ночь» наденется, когда вы вернётесь в звонок.')).toBeTruthy();
});
