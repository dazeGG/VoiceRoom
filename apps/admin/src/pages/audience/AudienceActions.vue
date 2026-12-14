<script setup lang="ts">
import { computed, ref } from 'vue';
import { MEANINGFUL_ACTIONS, type MetricsActivity } from '@voiceroom/shared/contracts/metrics';
import { Disclosure } from '@voiceroom/ui-kit/components';
import { formatCount } from '../../format.ts';
import { PageSection, RankList, SegmentControl, TableScroll, type RankItem } from '../../ui';
import { formatDayMonth } from '../day-series.ts';
import { hasCoverage } from '../metric-report.ts';
import { ACTION_PEOPLE_LABELS } from './labels.ts';

const props = defineProps<{ latest: MetricsActivity | undefined }>();

type Window = 'dau' | 'wau' | 'mau';
const WINDOWS: readonly { value: Window; label: string; words: string }[] = [
  { value: 'dau', label: 'День', words: 'за день' },
  { value: 'wau', label: '7 дней', words: 'за 7 дней' },
  { value: 'mau', label: '30 дней', words: 'за 30 дней' }
];
const options = WINDOWS.map(({ value, label }) => ({ value, label }));
const chosen = ref<Window>('wau');
function choose(value: string): void {
  const next = WINDOWS.find((item) => item.value === value);
  if (next) chosen.value = next.value;
}
const words = computed(() => WINDOWS.find((item) => item.value === chosen.value)?.words ?? 'за 7 дней');

const span = computed(() => {
  const row = props.latest;
  const counts = row?.windows[chosen.value];
  if (!row || !counts || !hasCoverage(counts.coverage) || counts.people === 0) return null;
  return counts;
});
const rows = computed(() =>
  span.value
    ? MEANINGFUL_ACTIONS.map((action) => ({
        action,
        label: ACTION_PEOPLE_LABELS[action],
        people: span.value?.actions[action].people ?? 0,
        accounts: span.value?.actions[action].accounts ?? 0
      })).sort((a, b) => b.people - a.people)
    : []
);
// The share is of everyone active in that window: one person is in as many rows as they did things.
const items = computed<RankItem[]>(() =>
  rows.value.map((row) => ({
    label: row.label,
    count: row.people,
    share: span.value ? row.people / span.value.people : undefined
  }))
);
const note = computed(() =>
  span.value && props.latest
    ? `Доля из ${formatCount(span.value.people)} чел. ${words.value} по ${formatDayMonth(props.latest.date)}. Один человек может быть в нескольких строках.`
    : ''
);
</script>

<template>
  <PageSection title="Что делают" :note="note">
    <SegmentControl
      size="sm"
      kind="radio"
      :options="options"
      :value="chosen"
      v-bind="{ ariaLabel: 'За какой срок' }"
      @change="choose"
    />
    <p v-if="!span" class="admin-metric-note">Нет данных</p>
    <template v-else>
      <RankList :items="items" :label="`Что делают ${words}`" />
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
