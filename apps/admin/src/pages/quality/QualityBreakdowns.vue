<script setup lang="ts">
import { computed } from 'vue';
import type { MetricsQualityDay } from '@voiceroom/shared/contracts/metrics';
import { formatCount, formatHours, formatPercent } from '../../format.ts';
import { PageSection, TableScroll } from '../../ui';
import { breakdownRows } from './quality-view.ts';

const props = defineProps<{ days: readonly MetricsQualityDay[] }>();
const tables = computed(() => [
  { key: 'client', title: 'Где связь хуже', first: 'Клиент', rows: breakdownRows(props.days, 'client') },
  { key: 'region', title: 'Серверы', first: 'Сервер', rows: breakdownRows(props.days, 'region') }
]);
</script>

<template>
  <div class="admin-quality__pair">
    <PageSection
      v-for="table in tables"
      :key="table.key"
      :title="table.title"
      :note="table.key === 'client' ? 'За период. Доли — от минутных оценок.' : undefined"
    >
      <p v-if="table.rows.length === 0" class="admin-metric-note">Нет данных</p>
      <TableScroll v-else variant="plain" :label="`${table.title}, таблица`">
        <table class="admin-data-table">
          <thead>
            <tr>
              <th scope="col">{{ table.first }}</th>
              <th scope="col" class="admin-data-table__num">Заходы</th>
              <th scope="col" class="admin-data-table__num">Часы</th>
              <th scope="col" class="admin-data-table__num">Нестабильная</th>
              <th scope="col" class="admin-data-table__num">Плохая связь</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in table.rows" :key="row.key">
              <th scope="row">{{ row.name }}</th>
              <td class="admin-data-table__num">{{ formatCount(row.stays) }}</td>
              <td class="admin-data-table__num">{{ formatHours(row.hours) }}</td>
              <td class="admin-data-table__num">{{ formatPercent(row.unstable) }}</td>
              <td class="admin-data-table__num">{{ formatPercent(row.bad) }}</td>
            </tr>
          </tbody>
        </table>
      </TableScroll>
    </PageSection>
  </div>
</template>
