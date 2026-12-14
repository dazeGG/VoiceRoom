<script setup lang="ts">
import { computed } from 'vue';
import type { MetricsQualityDay } from '@voiceroom/shared/contracts/metrics';
import { formatChartNumber } from '../../charts/chart-series.ts';
import { formatDay } from '../../format.ts';
import { TableScroll } from '../../ui';
import { coverageText } from '../metric-report.ts';
import { QUALITY_METRICS, totalsOf, type QualityMetricId } from './quality-view.ts';

const props = defineProps<{ days: readonly MetricsQualityDay[]; metric: QualityMetricId; group: string }>();

const spec = computed(() => QUALITY_METRICS.find((item) => item.id === props.metric) ?? QUALITY_METRICS[0]);
const columns = [
  { key: 'median', name: 'Медиана' },
  { key: 'p90', name: '90-й процентиль' },
  { key: 'worst', name: 'Худшее значение' }
] as const;
const verdicts = { good: 'Хорошо', unstable: 'Нестабильно', bad: 'Плохо' } as const;

const rows = computed(() =>
  props.days.map((day) => {
    const totals = totalsOf(day, props.group);
    const distribution = props.metric === 'good' ? totals?.polls : totals?.signals[props.metric];
    return { day, totals, distribution };
  })
);

const count = (value: number | null | undefined) => (typeof value === 'number' ? formatChartNumber(value) : '—');
function value(item: number | keyof typeof verdicts | null | undefined): string {
  if (typeof item === 'number')
    return props.metric === 'good' ? formatChartNumber(item) : (spec.value?.format(item) ?? '');
  return item ? verdicts[item] : '—';
}
</script>

<template>
  <TableScroll variant="plain" label="Дневные данные о качестве связи">
    <table class="admin-data-table admin-quality__days">
      <thead>
        <tr>
          <th scope="col">Дата</th>
          <th scope="col">Учёт</th>
          <th scope="col" class="admin-data-table__num">Заходы</th>
          <th scope="col" class="admin-data-table__num">Минуты в войсе</th>
          <th scope="col" class="admin-data-table__num">Минутные замеры</th>
          <th scope="col" class="admin-data-table__num">{{ metric === 'good' ? 'Оценки' : 'Значения' }}</th>
          <th v-for="column in columns" :key="column.key" scope="col" class="admin-data-table__num">
            {{ column.name }}
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="{ day, totals, distribution } in rows" :key="day.date">
          <th scope="row">{{ formatDay(day.date) }}</th>
          <td class="admin-quality__coverage">
            {{ coverageText(day.coverage) || (day.frozen ? 'Сохранено' : 'Учтено') }}
          </td>
          <td class="admin-data-table__num">{{ count(totals?.stays) }}</td>
          <td class="admin-data-table__num">{{ count(totals?.voiceMinutes) }}</td>
          <td class="admin-data-table__num">{{ count(totals?.sampledMinutes) }}</td>
          <td class="admin-data-table__num">{{ count(distribution?.count) }}</td>
          <td v-for="column in columns" :key="column.key" class="admin-data-table__num">
            {{ value(distribution?.[column.key]) }}
          </td>
        </tr>
      </tbody>
    </table>
  </TableScroll>
</template>
