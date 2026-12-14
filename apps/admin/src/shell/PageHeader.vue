<script setup lang="ts">
import { Tabs } from '@voiceroom/ui-kit/components';
import { computed } from 'vue';
import type { PeriodControl, RefreshStatus } from '../frame.ts';
import TimeRangePicker from '../TimeRangePicker.vue';
import Freshness from './Freshness.vue';

export interface PageTabItem {
  value: string;
  label: string;
  href: string;
}

/**
 * The top of the sheet: the page title, how fresh its numbers are and the period they cover,
 * and under them the pages of the section as tabs. A page puts its own period control and
 * refresh status here through the frame (usePeriod, useRefreshStatus).
 */
const props = defineProps<{
  title: string;
  refresh?: RefreshStatus | null | undefined;
  period?: PeriodControl | null | undefined;
  /** What stands where the freshness would, for a page that does not change. */
  still?: string | null | undefined;
  /** The section a page below it belongs to, over the title: an account's card, a call. */
  crumb?: string | null | undefined;
  /** The pages of the section; tabs show only for two or more. */
  tabs?: readonly PageTabItem[] | undefined;
  tabsLabel?: string | undefined;
  currentTab?: string | undefined;
}>();
const emit = defineEmits<{ selectTab: [value: string] }>();

const hasTabs = computed(() => (props.tabs?.length ?? 0) > 1);
const tab = computed({
  get: () => props.currentTab ?? props.tabs?.[0]?.value ?? '',
  set: (value: string) => emit('selectTab', value)
});
</script>

<template>
  <header class="admin-page-head">
    <p v-if="crumb" class="admin-page-head__crumb">{{ crumb }}</p>
    <div class="admin-page-head__row">
      <h1 class="admin-page-head__title">{{ title }}</h1>
      <div class="admin-page-head__tools">
        <Freshness v-if="refresh" :status="refresh" />
        <span v-else-if="still" class="admin-page-head__still">{{ still }}</span>
        <TimeRangePicker
          v-if="period"
          :value="period.value"
          :presets="period.presets"
          :with-time="period.withTime"
          :resolved="period.resolved"
          @change="period.onChange"
        />
      </div>
    </div>
    <Tabs v-if="hasTabs" v-model="tab" :label="tabsLabel ?? title" :items="tabs ?? []" />
  </header>
</template>
