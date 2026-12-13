<script setup lang="ts">
import { computed, ref } from 'vue';
import MetricExplorer from '../../charts/MetricExplorer.vue';
import { useRefreshStatus, usePeriod } from '../../frame.ts';
import Notice from '../../Notice.vue';
import { PRODUCT_PRESETS } from '../../time-range.ts';
import { SegmentControl } from '../../ui';
import { periodWords } from '../day-series.ts';
import { usePreviousMetricsReport, useMetricsReport } from '../use-metrics-report.ts';
import AudienceActions from './AudienceActions.vue';
import AudienceGroups from './AudienceGroups.vue';
import { activityAxis, activityGroups, activityLabels, type ActivityGroupId } from './activity-metrics.ts';
import { REFRESH_MS, useProductStats } from './use-product-stats.ts';

const range = usePeriod({ section: 'audience', presets: PRODUCT_PRESETS, resolved: () => resolved.value });
const stats = useProductStats(range);
const { resolved, trackingNote } = stats;
const metrics = useMetricsReport(range, REFRESH_MS);
const previousReport = usePreviousMetricsReport(range);

function reload(): void {
  stats.reload();
  metrics.reload();
}
useRefreshStatus(() => ({
  at: stats.loadedAt.value,
  everyMs: REFRESH_MS,
  busy: stats.busy.value || metrics.busy.value,
  reload
}));

const sources = computed(() => ({
  report: metrics.data.value,
  previousReport: previousReport.data.value,
  stats: stats.data.value,
  previousStats: stats.previous.value
}));
const axis = computed(() => activityAxis(sources.value));
const groups = computed(() => activityGroups(sources.value, trackingNote.value));
const words = computed(() => periodWords(range.value, axis.value));
const chosenGroup = ref<ActivityGroupId>('people');
const group = computed(() => groups.value.find((item) => item.id === chosenGroup.value) ?? groups.value[0]);
const chosenMetric = ref('');
const choices = computed(() => groups.value.map((item) => ({ value: item.id, label: item.label })));
const loading = computed(
  () => !metrics.data.value && !stats.data.value && !(metrics.failure.value && stats.failure.value)
);

function chooseGroup(id: string): void {
  const next = groups.value.find((item) => item.id === id);
  if (!next) return;
  chosenGroup.value = next.id;
  chosenMetric.value = '';
}
</script>

<template>
  <p v-if="loading" class="admin-metric-note" aria-busy="true">Загружаем…</p>
  <Notice
    v-if="metrics.failure.value && !metrics.data.value"
    :failure="metrics.failure.value"
    @retry="metrics.reload"
  />
  <Notice v-if="stats.failure.value && !stats.data.value" :failure="stats.failure.value" @retry="stats.reload" />
  <div v-if="group" class="admin-audience">
    <SegmentControl
      class="admin-audience__groups"
      size="sm"
      kind="tabs"
      :options="choices"
      :value="group.id"
      v-bind="{ ariaLabel: 'Что показать' }"
      @change="chooseGroup"
    />
    <MetricExplorer
      v-model="chosenMetric"
      label="Показатели"
      :metrics="group.metrics"
      :labels="activityLabels(axis)"
      :period="words.period"
      :legend="words.legend"
    />
    <div class="admin-audience__pair">
      <AudienceActions v-if="metrics.data.value" :latest="metrics.data.value.activity.at(-1)" />
      <AudienceGroups v-if="metrics.data.value" :weeks="metrics.data.value.groups" />
    </div>
  </div>
</template>
