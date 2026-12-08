<script setup lang="ts">
import { computed } from 'vue';
import {
  ACTIVITY_WINDOWS,
  LIVE_GROUP_KINDS,
  MEANINGFUL_ACTIONS,
  type MetricsReport
} from '@voiceroom/shared/contracts/metrics';
import TimeChart from '../../charts/TimeChart.vue';
import { formatDay, formatHours } from '../../format.ts';
import { EmptyState, ListItem, Panel } from '../../ui';
import { ACTION_LABELS, coverageText, GROUP_LABELS, hasCoverage } from '../metric-report.ts';

const props = defineProps<{ report: MetricsReport }>();
const dayLabels = computed(() => props.report.activity.map((day) => formatDay(day.date)));
const weekLabels = computed(() => props.report.groups.map((week) => formatDay(week.date)));
const latest = computed(() => props.report.activity.at(-1));
const hasActivity = computed(() => props.report.activity.some((row) => hasCoverage(row.windows.dau.coverage)));
const hasGroups = computed(() => props.report.groups.some((row) => hasCoverage(row.coverage)));
const windowNames = { dau: 'За день', wau: 'За 7 дней', mau: 'За 30 дней' } as const;
const kinds = ['var(--vr-accent)', 'var(--vr-success)', 'var(--vr-info)', 'var(--vr-warning)'] as const;

const charts = computed(() =>
  ACTIVITY_WINDOWS.map((window) => ({
    title: `Значимая активность · ${window.toUpperCase()}`,
    labels: dayLabels.value,
    series: [
      {
        name: 'Люди',
        color: 'var(--vr-accent)' as const,
        values: props.report.activity.map((row) =>
          hasCoverage(row.windows[window].coverage) ? row.windows[window].people : null
        )
      },
      {
        name: 'Только аккаунты',
        color: 'var(--vr-info)' as const,
        values: props.report.activity.map((row) =>
          hasCoverage(row.windows[window].coverage) ? row.windows[window].accounts : null
        )
      }
    ]
  }))
);
const connected = computed(() =>
  (['wau', 'mau'] as const).map((window) => ({
    name: windowNames[window],
    color: window === 'wau' ? ('var(--vr-accent)' as const) : ('var(--vr-info)' as const),
    values: props.report.connected.map((row) => (hasCoverage(row.coverage[window]) ? row[window] : null))
  }))
);
const groups = computed(() =>
  LIVE_GROUP_KINDS.map((kind, index) => ({
    name: GROUP_LABELS[kind],
    color: kinds[index] ?? kinds[0],
    values: props.report.groups.map((row) => (hasCoverage(row.coverage) ? row.roomKinds[kind].rooms : null))
  }))
);
</script>

<template>
  <EmptyState v-if="!hasGroups && !hasActivity" title="Нет данных за выбранный период" compact />
  <div v-else class="admin-metric-grid">
    <TimeChart v-if="hasGroups" title="Живые группы по неделям" kind="bar" :labels="weekLabels" :series="groups" />
    <TimeChart
      v-if="hasGroups"
      title="Часы совместного присутствия"
      :format="formatHours"
      :labels="weekLabels"
      :series="[
        {
          name: 'Часы',
          color: 'var(--vr-accent)',
          values: report.groups.map((row) => (hasCoverage(row.coverage) ? row.overlapSeconds / 3600 : null))
        }
      ]"
    />
    <template v-if="hasActivity">
      <TimeChart v-for="chart in charts" :key="chart.title" v-bind="chart" />
      <TimeChart title="Подключавшиеся аккаунты" :labels="dayLabels" :series="connected" />
    </template>
  </div>
  <Panel v-if="hasGroups" title="Учёт живых групп">
    <div v-for="week in report.groups" :key="week.date">
      <ListItem :text="`Неделя с ${formatDay(week.date)}`" />
      <p class="admin-metric-note">
        <template v-if="hasCoverage(week.coverage)">
          {{ week.rooms }} комн. · {{ week.people }} чел. · {{ week.unknownPersonStays }} подключ. без участника ·
        </template>
        {{ coverageText(week.coverage) || 'Период учтён полностью' }}
      </p>
    </div>
  </Panel>
  <Panel v-if="latest && hasActivity" :title="`Действия на ${formatDay(latest.date)}`" flush>
    <div class="admin-product__scroll" role="region" aria-label="Действия по периодам" tabindex="0">
      <table class="admin-product__table">
        <thead>
          <tr>
            <th scope="col">Действие</th>
            <th v-for="window in ACTIVITY_WINDOWS" :key="window" scope="col">{{ windowNames[window] }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="action in MEANINGFUL_ACTIONS" :key="action">
            <th scope="row">{{ ACTION_LABELS[action] }}</th>
            <td v-for="window in ACTIVITY_WINDOWS" :key="window">
              <template v-if="hasCoverage(latest.windows[window].coverage)">
                {{ latest.windows[window].actions[action].people }} чел. ({{
                  latest.windows[window].actions[action].accounts
                }}
                акк.)
              </template>
              <template v-else>Нет данных</template>
            </td>
          </tr>
          <tr>
            <th scope="row">Покрытие</th>
            <td v-for="window in ACTIVITY_WINDOWS" :key="window" class="admin-product__coverage">
              {{ coverageText(latest.windows[window].coverage) || 'Полное' }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </Panel>
</template>
