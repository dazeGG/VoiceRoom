<script setup lang="ts">
import { computed } from 'vue';
import { MEANINGFUL_ACTIONS, type MetricsActivity } from '@voiceroom/shared/contracts/metrics';
import { Disclosure } from '@voiceroom/ui-kit/components';
import { formatCount } from '../../format.ts';
import { PageSection, RankList, TableScroll, type RankItem } from '../../ui';
import { formatDayMonth } from '../day-series.ts';
import { hasCoverage } from '../metric-report.ts';
import { ACTION_PEOPLE_LABELS } from './labels.ts';

const props = defineProps<{ latest: MetricsActivity | undefined }>();

const week = computed(() => {
  const row = props.latest;
  if (!row || !hasCoverage(row.windows.wau.coverage) || row.windows.wau.people === 0) return null;
  return row.windows.wau;
});
const rows = computed(() =>
  week.value
    ? MEANINGFUL_ACTIONS.map((action) => ({
        action,
        label: ACTION_PEOPLE_LABELS[action],
        people: week.value?.actions[action].people ?? 0,
        accounts: week.value?.actions[action].accounts ?? 0
      })).sort((a, b) => b.people - a.people)
    : []
);
// The share is of everyone active that week: one person is in as many rows as they did things.
const items = computed<RankItem[]>(() =>
  rows.value.map((row) => ({
    label: row.label,
    count: row.people,
    share: week.value ? row.people / week.value.people : undefined
  }))
);
const note = computed(() =>
  week.value && props.latest
    ? `Доля из ${formatCount(week.value.people)} чел. за 7 дней по ${formatDayMonth(props.latest.date)}. Один человек может быть в нескольких строках.`
    : ''
);
</script>

<template>
  <PageSection title="Что делают" :note="note">
    <p v-if="!week" class="admin-metric-note">Нет данных</p>
    <template v-else>
      <RankList :items="items" label="Что делают за 7 дней" />
      <Disclosure title="Сколько из них с аккаунтом">
        <TableScroll variant="plain" label="Действия: люди и аккаунты">
          <table class="admin-data-table">
            <thead>
              <tr>
                <th scope="col">Действие</th>
                <th scope="col" class="admin-data-table__num">Людей</th>
                <th scope="col" class="admin-data-table__num">Из них аккаунтов</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in rows" :key="row.action">
                <th scope="row">{{ row.label }}</th>
                <td class="admin-data-table__num">{{ formatCount(row.people) }}</td>
                <td class="admin-data-table__num">{{ formatCount(row.accounts) }}</td>
              </tr>
            </tbody>
          </table>
        </TableScroll>
      </Disclosure>
    </template>
  </PageSection>
</template>
