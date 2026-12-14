<script setup lang="ts">
import { computed } from 'vue';
import { LIVE_GROUP_KINDS, type MetricsGroups } from '@voiceroom/shared/contracts/metrics';
import { formatCount, formatHours, plural } from '../../format.ts';
import { PageSection, TableScroll } from '../../ui';
import { formatWeek } from '../day-series.ts';
import { GROUP_LABELS, hasCoverage } from '../metric-report.ts';

const props = defineProps<{ weeks: readonly MetricsGroups[] }>();

const rows = computed(() =>
  [...props.weeks].reverse().map((week) => {
    const known = hasCoverage(week.coverage);
    const kinds = LIVE_GROUP_KINDS.filter((kind) => week.roomKinds[kind].rooms > 0).map(
      (kind) => `${GROUP_LABELS[kind]}: ${formatCount(week.roomKinds[kind].rooms)}`
    );
    if (known && week.unknownPersonStays > 0) {
      const count = week.unknownPersonStays;
      kinds.push(
        `${formatCount(count)} ${plural(count, ['подключение', 'подключения', 'подключений'])} без участника, ${formatHours(week.unknownPersonSeconds / 3600)}`
      );
    }
    return { week, known, label: formatWeek(week.date), kinds: kinds.join(' · ') };
  })
);
const known = computed(() => rows.value.some((row) => row.known));
const note = computed(() => {
  const parts = ['От 15 минут вместе.'];
  if (props.weeks.at(-1)?.coverage.provisional) parts.push('Текущая неделя предварительная.');
  if (props.weeks.some((week) => week.coverage.partial)) parts.push('Неполный учёт ранних недель.');
  return parts.join(' ');
});
</script>

<template>
  <PageSection title="Живые группы" :note="note">
    <p v-if="!known" class="admin-metric-note">Нет данных</p>
    <TableScroll v-else variant="plain" label="Живые группы по неделям">
      <table class="admin-data-table">
        <thead>
          <tr>
            <th scope="col">Неделя</th>
            <th scope="col" class="admin-data-table__num">Комнат</th>
            <th scope="col" class="admin-data-table__num">Людей</th>
            <th scope="col" class="admin-data-table__num">Часов вместе</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.week.date">
            <th scope="row">
              {{ row.label }}
              <span v-if="row.kinds" class="admin-audience__sub">{{ row.kinds }}</span>
            </th>
            <template v-if="row.known">
              <td class="admin-data-table__num">{{ formatCount(row.week.rooms) }}</td>
              <td class="admin-data-table__num">{{ formatCount(row.week.people) }}</td>
              <td class="admin-data-table__num">{{ formatHours(row.week.overlapSeconds / 3600) }}</td>
            </template>
            <td v-else colspan="3" class="admin-data-table__num admin-audience__sub">Нет данных</td>
          </tr>
        </tbody>
      </table>
    </TableScroll>
  </PageSection>
</template>
