<script setup lang="ts">
import { formatDay } from '../../format.ts';
import { usePeriod } from '../../frame.ts';
import Notice from '../../Notice.vue';
import { PRODUCT_PRESETS } from '../../time-range.ts';
import { EmptyState, Panel, TableScroll } from '../../ui';
import ProductRetention from '../product/ProductRetention.vue';
import { useMetricsReport } from '../use-metrics-report.ts';
import { useProductStats } from './use-product-stats.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The spans after registration the cohort table counts returns in, by the first day each starts on. */
const RETENTION_SPANS: readonly {
  key: 'returnedWeek1Pct' | 'returnedWeek2Pct' | 'returnedMonth1Pct';
  firstDay: number;
}[] = [
  { key: 'returnedWeek1Pct', firstDay: 1 },
  { key: 'returnedWeek2Pct', firstDay: 8 },
  { key: 'returnedMonth1Pct', firstDay: 15 }
];

/** Whether a span has begun for the week's first accounts: before that its 0% means nothing yet. */
const reached = (week: string, firstDay: number, now: number) =>
  Date.parse(`${week}T00:00:00+03:00`) + firstDay * DAY_MS <= now;
const heat = (value: number) => `${6 + Math.min(1, value / 55) * 50}%`;
const now = Date.now();

const range = usePeriod({ section: 'audience', presets: PRODUCT_PRESETS, resolved: () => resolved.value });
const { data: stats, failure, reload, resolved, trackingNote } = useProductStats(range);
const { data: report, failure: reportFailure, reload: reloadReport } = useMetricsReport(range);
</script>

<template>
  <Notice v-if="reportFailure && !report" :failure="reportFailure" @retry="reloadReport" />
  <p v-else-if="!report" aria-busy="true" class="admin-metric-note">Загружаем метрики…</p>
  <ProductRetention v-else :weeks="report.retention" />
  <Notice v-if="failure && !stats" :failure="failure" @retry="reload" />
  <p v-else-if="!stats" class="admin-metric-note" aria-busy="true">Загружаем…</p>
  <Panel v-else title="Возвращаемость по неделе регистрации" flush>
    <EmptyState v-if="stats.retention.length === 0" title="Пока нет аккаунтов." compact />
    <TableScroll v-else class="admin-product__scroll" label="Таблица возвращаемости">
      <table class="admin-product__table">
        <thead>
          <tr>
            <th scope="col">Неделя</th>
            <th scope="col">Аккаунтов</th>
            <th scope="col">Вернулись на 1–7 день</th>
            <th scope="col">На 8–14 день</th>
            <th scope="col">На 15–30 день</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="week in stats.retention" :key="week.week">
            <th scope="row">с {{ formatDay(week.week) }}</th>
            <td class="admin-metric-mono">{{ week.accounts }}</td>
            <td v-for="span in RETENTION_SPANS" :key="span.firstDay">
              <span
                v-if="reached(week.week, span.firstDay, now)"
                class="admin-product__cell"
                :style="{ '--heat': heat(week[span.key]) }"
              >
                {{ week[span.key] }}%
              </span>
              <span v-else class="admin-product__cell admin-product__cell--pending">—</span>
            </td>
          </tr>
        </tbody>
      </table>
    </TableScroll>
    <p class="admin-product__foot admin-metric-note">
      Доля аккаунтов недели, которые снова заходили в этот промежуток после регистрации; «—» — промежуток ещё не
      наступил. {{ trackingNote }} У более ранних недель проценты занижены.
    </p>
  </Panel>
</template>
