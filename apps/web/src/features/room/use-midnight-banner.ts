import { onBeforeUnmount, readonly, ref, watch } from 'vue';
import { state as roomClientState } from '@voiceroom/call/engine/core/room-runtime.store';
import { MAX_TIMER_MS, MIDNIGHT_BANNER_MS, isMidnightForced, msUntilNewYear } from '@/shared/season/midnight';
import { isNewYearSeason } from '@/shared/season/new-year';

/**
 * The «С Новым годом» banner: it comes at 00:00 local time on 1 January for whoever is in a room
 * call at that moment, and goes after ten minutes or when closed. Outside the season nothing is
 * scheduled. Dev builds can show it now with `?newyearMidnight=1`.
 */
export function useMidnightBanner() {
  const visible = ref(false);
  let arrive: ReturnType<typeof setTimeout> | undefined;
  let leave: ReturnType<typeof setTimeout> | undefined;

  function hide(): void {
    clearTimeout(leave);
    visible.value = false;
  }

  function show(): void {
    if (!roomClientState.joined) return;
    visible.value = true;
    clearTimeout(leave);
    leave = setTimeout(hide, MIDNIGHT_BANNER_MS);
  }

  watch(
    () => roomClientState.joined,
    (joined) => {
      clearTimeout(arrive);
      if (!joined) {
        hide();
        return;
      }
      if (isMidnightForced()) {
        show();
        return;
      }
      if (!isNewYearSeason()) return;
      const wait = msUntilNewYear(new Date());
      // The season holds at most 17 days to the turn of the year; a longer wait is the dev override far from it.
      if (wait <= MAX_TIMER_MS) arrive = setTimeout(show, wait);
    },
    { immediate: true }
  );

  onBeforeUnmount(() => {
    clearTimeout(arrive);
    clearTimeout(leave);
  });

  return { visible: readonly(visible), hide };
}
