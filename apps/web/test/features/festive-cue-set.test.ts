import { createPinia, setActivePinia } from 'pinia';
import { render } from '@testing-library/vue';
import { defineComponent, nextTick } from 'vue';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { getCueSet, setCueSet } from '@voiceroom/call/engine/media/cue-files';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import { useFestiveCueSet } from '@/shared/season/cue-set';

beforeEach(() => {
  localStorage.clear();
  setActivePinia(createPinia());
  setCueSet('standard');
});

afterEach(() => setCueSet('standard'));

function mountBinding() {
  const appearance = useAppearanceStore();
  render(defineComponent(() => (useFestiveCueSet(), () => null)));
  return appearance;
}

test('the New Year set plays only while the season is on and the sound switch is on', async () => {
  const appearance = mountBinding();
  appearance.newYearSeason = false;
  await nextTick();
  expect(getCueSet()).toBe('standard');

  appearance.newYearSeason = true;
  await nextTick();
  expect(getCueSet()).toBe('newyear');

  appearance.setNewYearSounds(false);
  await nextTick();
  expect(getCueSet()).toBe('standard');

  appearance.setNewYearSounds(true);
  await nextTick();
  expect(getCueSet()).toBe('newyear');

  appearance.newYearSeason = false;
  await nextTick();
  expect(getCueSet()).toBe('standard');
});

test('a saved "off" keeps the standard set from the first mount', () => {
  localStorage.setItem('voiceroom.newYearSounds', 'false');
  const appearance = mountBinding();
  appearance.newYearSeason = true;
  expect(getCueSet()).toBe('standard');
});
