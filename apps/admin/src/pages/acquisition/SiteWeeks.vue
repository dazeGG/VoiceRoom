<script setup lang="ts">
import { computed } from 'vue';
import { formatCount } from '../../format.ts';
import { TableScroll } from '../../ui';
import { formatSpan, sumKnown, weeksOf } from './acquisition-days.ts';
import type { SiteDay } from './site-metrics.ts';

/** The days of the report as weeks, newest first. A week without an observed date has «—», not zero. */
const props = defineProps<{ days: readonly SiteDay[]; showCreateRoom: boolean }>();
const rows = computed(() =>
  weeksOf(props.days).map((week) => {
    const sum = (key: 'visits' | 'browserClicks' | 'downloadClicks' | 'createRoomClicks') => {
      const total = sumKnown(week.days.map((day) => day[key] ?? null));
      return total === null ? '—' : formatCount(total);
    };
    return {
      key: week.from,
      label: formatSpan(week.from, week.to),
      visits: sum('visits'),
      createRoom: sum('createRoomClicks'),
      browser: sum('browserClicks'),
      download: sum('downloadClicks')
    };
  })
);
</script>

<template>
  <TableScroll variant="plain" label="Статистика сайта по неделям">
    <table class="admin-data-table admin-acq-table">
      <thead>
        <tr>
          <th scope="col">Неделя</th>
          <th scope="col" class="admin-data-table__num">Визиты</th>
          <th v-if="showCreateRoom" scope="col" class="admin-data-table__num">Создать комнату</th>
          <th scope="col" class="admin-data-table__num">Открыть в браузере на странице загрузки</th>
          <th scope="col" class="admin-data-table__num">Скачать на странице загрузки</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="row.key">
          <th scope="row">{{ row.label }}</th>
          <td class="admin-data-table__num">{{ row.visits }}</td>
          <td v-if="showCreateRoom" class="admin-data-table__num">{{ row.createRoom }}</td>
          <td class="admin-data-table__num">{{ row.browser }}</td>
          <td class="admin-data-table__num">{{ row.download }}</td>
        </tr>
      </tbody>
    </table>
  </TableScroll>
</template>
