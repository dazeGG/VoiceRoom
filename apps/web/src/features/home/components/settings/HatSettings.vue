<script setup lang="ts">
// The «Новогодняя шапка» section of the profile settings: the picker for the
// hat other people see on the avatar, and the heart that keeps one hat on the
// profile card after the season. Shown in the season (or under the client
// override) once the account's hats are loaded.
import { computed, useTemplateRef, watch, type ComponentPublicInstance } from 'vue';
import { Callout, HatPicker, SettingsGroup, type HatPickerOption } from '@voiceroom/ui-kit/components';
import { ANTLERS_GOAL_MINUTES, isHatId, type HatId } from '@voiceroom/shared/contracts/hats';
import { useHatSectionStore } from '@/entities/hats/hat-section.store';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import { t } from '@/shared/i18n';
import { isNewYearSeason } from '@/shared/season/new-year';

import { hatLabel } from '../../model/hat-label';

const props = defineProps<{ name: string; src: string | null; colorKey: string; phone?: boolean }>();

const myHats = useMyHatsStore();
const section = useHatSectionStore();
const root = useTemplateRef<ComponentPublicInstance>('root');
const visible = computed(() => myHats.hats !== null && (myHats.hats.season || isNewYearSeason()));

// Something offered hats: this section is what the person came for, so it scrolls to the top of the dialog.
watch(
  [() => section.pending, root],
  ([pending, group]) => {
    if (!pending || !group) return;
    const element: unknown = group.$el;
    if (element instanceof HTMLElement && typeof element.scrollIntoView === 'function')
      element.scrollIntoView({ block: 'start' });
    section.consume();
  },
  { flush: 'post', immediate: true }
);

const options = computed<HatPickerOption[]>(() => {
  const hats = myHats.hats;
  const earned = (hat: HatId) => hats?.earned.includes(hat) ?? false;
  const hours = Math.floor((hats?.progress.antlersMinutes ?? 0) / 60);
  const goalHours = ANTLERS_GOAL_MINUTES / 60;
  return [
    { value: 'none', label: hatLabel(null) },
    { value: 'santa', label: hatLabel('santa') },
    { value: 'knit', label: hatLabel('knit') },
    { value: 'party', label: hatLabel('party'), hint: t('За звонок втроём'), locked: !earned('party'), loops: true },
    {
      value: 'antlers',
      label: hatLabel('antlers'),
      hint: t('10 часов в голосе · {p0} из 10', { p0: Math.min(hours, goalHours) }),
      locked: !earned('antlers'),
      progress: earned('antlers')
        ? 100
        : Math.min(100, ((hats?.progress.antlersMinutes ?? 0) / ANTLERS_GOAL_MINUTES) * 100),
      loops: true
    },
    {
      value: 'midnight',
      label: hatLabel('midnight'),
      hint: t('Зайти в голос 1 января до 8:00'),
      locked: !earned('midnight'),
      loops: true
    }
  ];
});

const worn = computed(() => myHats.hats?.worn ?? 'none');

function choose(value: string): void {
  if (value === 'none') void myHats.wear(null);
  else if (isHatId(value)) void myHats.wear(value);
}

function setHeart(hat: HatId | null): void {
  void myHats.setHeart(hat);
}
</script>

<template>
  <SettingsGroup
    v-if="visible"
    ref="root"
    :heading="phone ? undefined : t('Новогодняя шапка')"
    :description="t('Её видят все: в звонках, чатах и списках друзей.')"
  >
    <HatPicker
      :model-value="worn"
      :heart="myHats.heartHat"
      :options="options"
      :name="props.name"
      :src="props.src"
      :color-key="props.colorKey"
      :heart-label="t('Любимая')"
      :disabled="myHats.saving"
      :aria-label="t('Новогодняя шапка')"
      @update:model-value="choose"
      @update:heart="setHeart"
    />
    <Callout v-if="myHats.failure" tone="danger" :text="myHats.failure" />
    <p class="settings__hat-note">{{ t('После 14 января в профиле останется только шапка с сердечком.') }}</p>
  </SettingsGroup>
</template>
