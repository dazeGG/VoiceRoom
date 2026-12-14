<script setup lang="ts">
import { computed } from 'vue';
import type { AccountDetail } from '@voiceroom/shared/contracts/admin';
import MetricExplorer from '../charts/MetricExplorer.vue';
import type { ExplorerMetric } from '../charts/metric-explorer.ts';
import { formatCount, formatDay, formatHours } from '../format.ts';
import { PageSection } from '../ui';

const props = defineProps<{ days: AccountDetail['days'] }>();
const labels = computed(() => props.days.map((day) => formatDay(day.day)));
const metrics = computed<ExplorerMetric[]>(() => [
  {
    id: 'messages',
    label: 'Сообщения',
    current: props.days.map((day) => day.messages),
    mode: 'sum',
    format: formatCount,
    what: 'Сколько сообщений аккаунт написал за день.'
  },
  {
    id: 'voice',
    label: 'Время в войсе',
    current: props.days.map((day) => day.voiceMinutes / 60),
    mode: 'sum',
    format: formatHours,
    what: 'Сколько часов аккаунт провёл в голосовых звонках за день.'
  },
  {
    id: 'active',
    label: 'Активные дни',
    current: props.days.map((day) => (day.active ? 1 : 0)),
    mode: 'sum',
    format: formatCount,
    top: 1,
    what: 'Дни, в которые аккаунт заходил: единица в день, когда заходил.'
  }
]);
</script>

<template>
  <PageSection title="Активность" :note="`За ${days.length} дней`">
    <MetricExplorer :metrics="metrics" :labels="labels" :period="`${days.length} дней`" label="Активность аккаунта" />
  </PageSection>
</template>
