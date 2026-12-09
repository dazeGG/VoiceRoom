import { watch } from 'vue';
import { setCueSet } from '@voiceroom/call/engine';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';

/** Tells the sound engine which cue set to play: the New Year set while its season and switch are on. */
export function useFestiveCueSet(): void {
  const appearance = useAppearanceStore();
  watch(
    () => appearance.festiveSounds,
    (festive) => setCueSet(festive ? 'newyear' : 'standard'),
    { immediate: true }
  );
}
