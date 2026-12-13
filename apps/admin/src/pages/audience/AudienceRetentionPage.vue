<script setup lang="ts">
import { computed } from 'vue';
import { usePeriod, useRefreshStatus } from '../../frame.ts';
import Notice from '../../Notice.vue';
import { PRODUCT_PRESETS } from '../../time-range.ts';
import { BigNumber, EmptyState, PageSection } from '../../ui';
import { hasCoverage } from '../metric-report.ts';
import { useMetricsReport } from '../use-metrics-report.ts';
import RetentionTable from './RetentionTable.vue';
import {
  cohortRows,
  REGISTRATION_COLUMNS,
  registrationRows,
  RETENTION_COLUMNS,
  weeksText,
  weightedAverage
} from './retention-view.ts';
import { REFRESH_MS, useProductStats } from './use-product-stats.ts';

const range = usePeriod({ section: 'audience', presets: PRODUCT_PRESETS, resolved: () => resolved.value });
const stats = useProductStats(range);
const { resolved, trackingNote } = stats;
const metrics = useMetricsReport(range, REFRESH_MS);
const report = metrics.data;

function reload(): void {
  stats.reload();
  metrics.reload();
}
useRefreshStatus(() => ({
  at: metrics.loadedAt.value,
  everyMs: REFRESH_MS,
  busy: stats.busy.value || metrics.busy.value,
  reload
}));

const weeks = computed(() => report.value?.retention ?? []);
const available = computed(() => weeks.value.some((week) => hasCoverage(week.coverage) && week.cohortSize > 0));
const cohorts = computed(() => cohortRows(weeks.value));
const averages = computed(() =>
  [
    { window: 'w1', label: 'Возвращаются через неделю' },
    { window: 'w4', label: 'Через четыре недели' }
  ].flatMap(({ window, label }) => {
    const average = weightedAverage(weeks.value, window === 'w1' ? 'w1' : 'w4');
    return average ? [{ label, percent: average.percent, text: `В среднем за ${weeksText(average.cohorts)}` }] : [];
  })
);
const registrations = computed(() => registrationRows(stats.data.value?.retention ?? [], Date.now()));
const percent = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
</script>

<template>
  <div class="admin-audience">
    <Notice v-if="metrics.failure.value && !report" :failure="metrics.failure.value" @retry="metrics.reload" />
    <p v-else-if="!report" aria-busy="true" class="admin-metric-note">Загружаем метрики…</p>
    <template v-else>
      <PageSection title="По неделе первого наблюдения">
        <template #note>Аккаунты и гости вместе. Процент виден для когорт от пяти человек.</template>
        <EmptyState v-if="!available" title="Нет когорт за выбранный период" compact />
        <template v-else>
          <div class="admin-audience__averages">
            <BigNumber
              v-for="average in averages"
              :key="average.label"
              :label="average.label"
              :value="`${percent.format(average.percent)}%`"
              :change="average.text"
            />
            <p class="admin-metric-note admin-audience__explain">
              Каждая строка — люди, которых мы впервые увидели в эту неделю. Дальше видно, какая их часть вернулась. Чем
              ярче ячейка, тем больше вернулось. Пустая ячейка — неделя ещё не закончилась или не учтена.
            </p>
          </div>
          <RetentionTable
            label="Возвращаемость людей"
            first="Впервые пришли"
            size="Людей"
            :columns="RETENTION_COLUMNS"
            :rows="cohorts"
          />
        </template>
      </PageSection>
    </template>
    <Notice v-if="stats.failure.value && !stats.data.value" :failure="stats.failure.value" @retry="stats.reload" />
    <p v-else-if="!stats.data.value" class="admin-metric-note" aria-busy="true">Загружаем…</p>
    <PageSection v-else title="По неделе регистрации">
      <template #note
        >Доля аккаунтов недели, которые снова заходили в этот промежуток после регистрации. Пустая ячейка — промежуток
        ещё не наступил. {{ trackingNote }} У более ранних недель проценты занижены.</template
      >
      <EmptyState v-if="registrations.length === 0" title="Пока нет аккаунтов." compact />
      <RetentionTable
        v-else
        label="Возвращаемость по неделе регистрации"
        first="Зарегистрировались"
        size="Аккаунтов"
        :columns="REGISTRATION_COLUMNS"
        :rows="registrations"
      />
    </PageSection>
  </div>
</template>
