<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  QUALITY_SIGNALS,
  QUALITY_VERDICTS,
  type MetricsQualityDay,
  type QualityBreakdown
} from '@voiceroom/shared/contracts/metrics';
import TimeChart from '../../charts/TimeChart.vue';
import { formatChartNumber, type ChartSeries } from '../../charts/chart-series.ts';
import { formatDay, formatPercent } from '../../format.ts';
import { Button, EmptyState, Panel, Select, TableScroll } from '../../ui';
import { coverageText, GROUP_LABELS } from '../metric-report.ts';

const props = defineProps<{ days: MetricsQualityDay[] }>();
const metrics = {
  polls: 'Оценки связи',
  uplinkLossPct: 'Потери от клиента, %',
  jitterBufferMs: 'Задержка в джиттер-буфере, мс',
  rttMs: 'Время туда и обратно (RTT), мс',
  concealedPct: 'Восстановленная речь, %',
  gapsPerMin: 'Разрывы на минуту речи'
} as const;
const options = (['polls', ...QUALITY_SIGNALS] as const).map((value) => ({ value, label: metrics[value] }));
const signal = ref<keyof typeof metrics>('polls');
const selected = ref('all');
const percentiles = [
  { key: 'median', name: 'Медиана', color: 'var(--vr-accent)' },
  { key: 'p90', name: '90-й процентиль', color: 'var(--vr-warning)' },
  { key: 'worst', name: 'Худшее значение', color: 'var(--vr-danger)' }
] as const;
const verdicts = {
  good: { name: 'Хорошо', color: 'var(--vr-success)' },
  unstable: { name: 'Нестабильно', color: 'var(--vr-warning)' },
  bad: { name: 'Плохо', color: 'var(--vr-danger)' }
} as const;
const clients = { desktop_app: 'Приложение', browser: 'Браузер', mobile: 'Телефон', unknown: 'Клиент неизвестен' };
const regions = { spb: 'Санкт-Петербург', moscow: 'Москва', unknown: 'Регион неизвестен' };
const rooms = { ...GROUP_LABELS, call: 'Личные звонки', meet: 'Встречи' };
const keyOf = ({ client, region, roomKind }: QualityBreakdown) => [client, region, roomKind].join('/');
const breakdowns = computed(() => {
  const groups = new Map<string, string>([['all', 'Все подключения']]);
  for (const day of props.days) {
    for (const group of day.breakdowns) {
      groups.set(keyOf(group), [clients[group.client], regions[group.region], rooms[group.roomKind]].join(' · '));
    }
  }
  return [...groups].map(([value, label]) => ({ value, label }));
});
const activeGroup = computed(() =>
  breakdowns.value.some(({ value }) => value === selected.value) ? selected.value : 'all'
);
const rows = computed(() => {
  const metric = signal.value;
  return props.days.map((day) => {
    const totals =
      activeGroup.value === 'all' ? day.totals : day.breakdowns.find((group) => keyOf(group) === activeGroup.value);
    return { day, totals, distribution: metric === 'polls' ? totals?.polls : totals?.signals[metric] };
  });
});
const hasSamples = computed(() => rows.value.some(({ totals }) => (totals?.sampledMinutes ?? 0) > 0));
const hasValues = computed(() => rows.value.some(({ distribution }) => (distribution?.count ?? 0) > 0));
const series = computed<ChartSeries[]>(() =>
  signal.value === 'polls'
    ? QUALITY_VERDICTS.map((verdict) => ({
        ...verdicts[verdict],
        values: rows.value.map(({ totals }) =>
          totals?.polls.count ? (100 * totals.polls[verdict]) / totals.polls.count : null
        )
      }))
    : percentiles.map(({ key, name, color }) => ({
        name,
        color,
        values: rows.value.map(({ distribution }) => {
          const value = distribution?.[key];
          return typeof value === 'number' ? value : null;
        })
      }))
);

function chooseMetric(value: string | null | undefined) {
  signal.value = options.find((option) => option.value === value)?.value ?? 'polls';
}

function cell(value: number | keyof typeof verdicts | null | undefined) {
  if (typeof value === 'number') return formatChartNumber(value);
  return value ? verdicts[value].name : '—';
}
</script>

<template>
  <Panel title="Качество связи">
    <div class="admin-product__quality">
      <div class="admin-metric-toolbar">
        <Button href="/calls" variant="outline" size="sm">Потери, джиттер и задержка в звонках</Button>
        <Button href="/quality/feedback" variant="outline" size="sm">Отзывы о звонках</Button>
      </div>
      <EmptyState v-if="!days.length" title="Нет дневных данных о качестве связи" compact />
      <template v-else>
        <div class="admin-product__quality-filters">
          <Select
            :model-value="signal"
            :options="options"
            label="Показатель качества"
            size="sm"
            @update:model-value="chooseMetric"
          />
          <Select
            :model-value="activeGroup"
            :options="breakdowns"
            label="Группа подключений"
            size="sm"
            @update:model-value="selected = $event ?? 'all'"
          />
        </div>
        <TimeChart
          v-if="hasValues"
          :title="metrics[signal]"
          :labels="days.map(({ date }) => formatDay(date))"
          :series="series"
          :kind="signal === 'polls' ? 'bar' : 'line'"
          :format="signal === 'polls' ? formatPercent : formatChartNumber"
        />
        <EmptyState
          v-else
          :title="hasSamples ? 'Нет значений для этого показателя' : 'Нет замеров за выбранный период'"
          compact
        />
        <TableScroll class="admin-product__scroll" label="Дневные данные о качестве связи">
          <table class="admin-product__table admin-product__table--quality">
            <thead>
              <tr>
                <th scope="col">Дата (МСК)</th>
                <th scope="col">Учёт</th>
                <th scope="col">Заходы</th>
                <th scope="col">Минуты в войсе</th>
                <th scope="col">Минутные замеры</th>
                <th scope="col">{{ signal === 'polls' ? 'Оценки' : 'Значения' }}</th>
                <th v-for="column in percentiles" :key="column.key" scope="col">{{ column.name }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="{ day, totals, distribution } in rows" :key="day.date">
                <th scope="row">{{ day.date }}</th>
                <td class="admin-product__coverage">
                  {{ coverageText(day.coverage) || (day.frozen ? 'Сохранено' : 'Учтено') }}
                </td>
                <td>{{ cell(totals?.stays) }}</td>
                <td>{{ cell(totals?.voiceMinutes) }}</td>
                <td>{{ cell(totals?.sampledMinutes) }}</td>
                <td>{{ cell(distribution?.count) }}</td>
                <td v-for="column in percentiles" :key="column.key">{{ cell(distribution?.[column.key]) }}</td>
              </tr>
            </tbody>
          </table>
        </TableScroll>
      </template>
    </div>
  </Panel>
</template>
