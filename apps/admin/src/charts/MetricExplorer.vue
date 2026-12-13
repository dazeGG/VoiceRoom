<script setup lang="ts">
import { computed, ref } from 'vue';
import { MetricPicker, type MetricPickerOption } from '@voiceroom/ui-kit/components';
import { BigNumber } from '../ui';
import TimeChart from './TimeChart.vue';
import type { ChartSeries } from './chart-series.ts';
import {
  aggregate,
  changeText,
  comparedFigures,
  hasData,
  UNFINISHED_DAY_NOTE,
  type ExplorerMetric
} from './metric-explorer.ts';

const NO_DATA = 'Нет данных';

const props = defineProps<{
  metrics: readonly ExplorerMetric[];
  /** One label per point of the period, for the axis and the tooltip. */
  labels: readonly string[];
  /** The period in words, over the figure: «30 дней». */
  period: string;
  /** What the two lines are called; «эти 30 дней» and «прошлые 30 дней» when left out. */
  legend?: { current: string; previous: string } | undefined;
  /** The name of the list of metrics. */
  label?: string | undefined;
}>();
/** The chosen metric's id; the explorer keeps it itself when nobody binds it. */
const model = defineModel<string>();
const own = ref<string | undefined>();

const selectedId = computed(() => {
  const wanted = model.value ?? own.value;
  return props.metrics.some((metric) => metric.id === wanted) ? wanted : props.metrics[0]?.id;
});
const selected = computed(() => props.metrics.find((metric) => metric.id === selectedId.value));

function describe(metric: ExplorerMetric) {
  const current = aggregate(metric.current, metric.mode);
  const compared = comparedFigures(metric);
  return {
    value: current === null ? NO_DATA : metric.format(current),
    change: compared ? changeText(compared.current, compared.previous, metric.changeUnit) : null
  };
}

const options = computed<MetricPickerOption[]>(() =>
  props.metrics.map((metric) => {
    const { value, change } = describe(metric);
    return {
      id: metric.id,
      label: metric.label,
      valueText: value,
      changeText: change ?? undefined,
      spark: metric.current
    };
  })
);

const view = computed(() => {
  const metric = selected.value;
  if (!metric) return null;
  const { value, change } = describe(metric);
  const legend = props.legend ?? { current: `эти ${props.period}`, previous: `прошлые ${props.period}` };
  const series: ChartSeries[] = [{ name: legend.current, values: metric.current, color: 'var(--vr-accent)' }];
  if (known(metric.previous)) {
    series.push({
      name: legend.previous,
      values: (metric.previous ?? []).slice(0, props.labels.length),
      color: 'var(--vr-text-3)',
      dashed: true
    });
  }
  return {
    metric,
    value,
    change,
    legend,
    series,
    hasData: hasData(metric),
    hasPrevious: series.length > 1,
    withoutToday: Boolean(change && metric.unfinishedLast)
  };
});

function known(values: readonly (number | null)[] | undefined): boolean {
  return (values ?? []).some((value) => value !== null);
}

function choose(id: string): void {
  own.value = id;
  model.value = id;
}
</script>

<template>
  <div v-if="view" class="admin-explorer-box">
    <div class="admin-explorer">
      <MetricPicker
        class="admin-explorer__picker"
        :label="label ?? 'Показатель'"
        :options="options"
        :model-value="selectedId ?? ''"
        @update:model-value="choose"
      />
      <div class="admin-explorer__main">
        <div class="admin-explorer__head">
          <BigNumber
            :label="`${view.metric.label} · ${period}`"
            :value="view.value"
            :change="view.change ?? undefined"
            :against="view.change ? 'к прошлому периоду' : undefined"
          />
          <p v-if="view.hasData && view.hasPrevious" class="admin-explorer__legend">
            <span v-if="view.withoutToday">{{ UNFINISHED_DAY_NOTE }}</span>
            <span class="admin-explorer__key"
              ><span class="admin-explorer__swatch" aria-hidden="true" />{{ view.legend.current }}</span
            >
            <span class="admin-explorer__key"
              ><span class="admin-explorer__swatch admin-explorer__swatch--dashed" aria-hidden="true" />{{
                view.legend.previous
              }}</span
            >
          </p>
        </div>
        <TimeChart
          v-if="view.hasData"
          bare
          :title="view.metric.label"
          :labels="labels"
          :series="view.series"
          :format="view.metric.format"
          :floor="view.metric.floor"
          :top="view.metric.top"
          :height="220"
        />
        <p v-else class="admin-explorer__empty">{{ NO_DATA }}</p>
        <p class="admin-explorer__what">{{ view.metric.what }}</p>
      </div>
    </div>
  </div>
</template>
