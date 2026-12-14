<script setup lang="ts">
import { computed, ref } from 'vue';
import { Disclosure } from '@voiceroom/ui-kit/components';
import MetricExplorer from '../../charts/MetricExplorer.vue';
import { usePeriod, useRefreshStatus } from '../../frame.ts';
import Notice from '../../Notice.vue';
import { useCan } from '../../staff.store.ts';
import { pathOf } from '../../tabs.ts';
import { PRODUCT_PRESETS } from '../../time-range.ts';
import { Button, EmptyState, Select } from '../../ui';
import { formatDay } from '../../format.ts';
import { withUnfinishedDay } from '../../charts/metric-explorer.ts';
import { CUT_NOTE, cutToCap, endsToday, periodWords } from '../day-series.ts';
import { usePreviousMetricsReport, useMetricsReport } from '../use-metrics-report.ts';
import QualityBreakdowns from './QualityBreakdowns.vue';
import QualityDays from './QualityDays.vue';
import {
  ALL_CONNECTIONS,
  groupOptions,
  QUALITY_METRICS,
  qualityMetrics,
  type QualityMetricId
} from './quality-view.ts';

const emit = defineEmits<{ openCalls: [] }>();
const canRooms = useCan('rooms.view');
const REFRESH_MS = 300_000;

/** A plain click moves inside the app; a modified one keeps its address for the browser (a new tab). */
function openCalls(event: MouseEvent): void {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
  event.preventDefault();
  emit('openCalls');
}
const range = usePeriod({ section: 'quality', presets: PRODUCT_PRESETS });
const { data: report, failure, busy, loadedAt, reload } = useMetricsReport(range, REFRESH_MS);
const previous = usePreviousMetricsReport(range);
useRefreshStatus(() => ({ at: loadedAt.value, everyMs: REFRESH_MS, busy: busy.value, reload }));

const days = computed(() => report.value?.quality ?? []);
const options = computed(() => groupOptions(days.value));
const chosenGroup = ref(ALL_CONNECTIONS);
const group = computed(() =>
  options.value.some(({ value }) => value === chosenGroup.value) ? chosenGroup.value : ALL_CONNECTIONS
);
const view = computed(() => qualityMetrics(days.value, previous.data.value?.quality ?? null, group.value));
const metrics = computed(() => withUnfinishedDay(view.value.metrics, endsToday(view.value.axis.at(-1))));
const cut = computed(() => cutToCap(range.value, view.value.axis));
const words = computed(() => periodWords(range.value, view.value.axis, cut.value));
const chosenMetric = ref('');
const metric = computed<QualityMetricId>(
  () => QUALITY_METRICS.find((item) => item.id === chosenMetric.value)?.id ?? 'good'
);
const hasSamples = computed(() =>
  days.value.some((day) => day.totals.sampledMinutes > 0 || day.totals.polls.count > 0)
);
</script>

<template>
  <Notice v-if="failure && !report" :failure="failure" @retry="reload" />
  <p v-else-if="!report" aria-busy="true" class="admin-metric-note">Загружаем метрики…</p>
  <div v-else class="admin-quality">
    <div class="admin-metric-toolbar">
      <Select
        v-if="days.length"
        class="admin-quality__group"
        :model-value="group"
        :options="options"
        label="Группа подключений"
        size="sm"
        @update:model-value="chosenGroup = $event ?? ALL_CONNECTIONS"
      />
      <Button
        v-if="canRooms"
        :href="pathOf({ tab: 'calls', accountId: null })"
        variant="outline"
        size="sm"
        @click="openCalls"
        >Потери, джиттер и задержка в звонках</Button
      >
    </div>
    <EmptyState v-if="!days.length" title="Нет дневных данных о качестве связи" compact />
    <template v-else>
      <MetricExplorer
        v-model="chosenMetric"
        label="Показатели связи"
        :metrics="metrics"
        :labels="view.axis.map(formatDay)"
        :period="words.period"
        :legend="words.legend"
      />
      <p v-if="cut" class="admin-metric-note">{{ CUT_NOTE }}</p>
      <p v-if="!hasSamples" class="admin-metric-note">Нет замеров за выбранный период.</p>
      <Disclosure title="По дням" :count="days.length">
        <p class="admin-metric-note">
          Медиана, 90-й процентиль и худшее значение каждого дня для выбранного показателя.
        </p>
        <QualityDays :days="days" :metric="metric" :group="group" />
      </Disclosure>
      <QualityBreakdowns :days="days" />
    </template>
  </div>
</template>
