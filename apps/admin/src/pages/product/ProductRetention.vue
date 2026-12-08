<script setup lang="ts">
import { computed } from 'vue';
import { RETENTION_WINDOWS, type MetricsRetention } from '@voiceroom/shared/contracts/metrics';
import { formatDay, formatPercent } from '../../format.ts';
import { EmptyState, Panel } from '../../ui';
import { coverageText, hasCoverage } from '../metric-report.ts';

const props = defineProps<{ weeks: MetricsRetention[] }>();
const available = computed(() => props.weeks.some((week) => hasCoverage(week.coverage) && week.cohortSize > 0));
</script>

<template>
  <Panel title="Возвращаемость по неделе первого наблюдения" flush>
    <EmptyState v-if="!available" title="Нет когорт за выбранный период" compact />
    <div v-else class="admin-product__scroll" role="region" aria-label="Возвращаемость людей" tabindex="0">
      <table class="admin-product__table">
        <thead>
          <tr>
            <th scope="col">Начало когорты</th>
            <th scope="col">Размер когорты</th>
            <th v-for="window in RETENTION_WINDOWS" :key="window" scope="col">{{ window.toUpperCase() }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="week in weeks" :key="week.date">
            <th scope="row">
              {{ formatDay(week.date) }}
              <span v-if="week.coverage.partial" class="admin-metric-note"> · Неполный учёт</span>
            </th>
            <td>{{ hasCoverage(week.coverage) ? week.cohortSize : 'Нет данных' }}</td>
            <td v-for="window in RETENTION_WINDOWS" :key="window">
              <template v-if="week.windows[window].retained === null">Нет данных</template>
              <template v-else>
                {{ week.windows[window].retained }} из {{ week.cohortSize }}
                <span v-if="week.windows[window].rate !== null">
                  · {{ formatPercent((week.windows[window].rate ?? 0) * 100) }}</span
                >
                <span v-if="week.windows[window].coverage.provisional" class="admin-metric-note">
                  · Предварительно</span
                >
                <span
                  v-else-if="week.windows[window].coverage.partial"
                  :title="coverageText(week.windows[window].coverage)"
                  class="admin-metric-note"
                >
                  · Неполный учёт</span
                >
              </template>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p class="admin-product__foot admin-metric-note">
      В когорты входят гости и аккаунты. Процент виден для когорт от пяти человек.
    </p>
  </Panel>
</template>
