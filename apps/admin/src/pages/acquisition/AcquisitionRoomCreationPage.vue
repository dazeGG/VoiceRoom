<script setup lang="ts">
import { computed } from 'vue';
import type { RoomCreationReport } from '@voiceroom/shared/contracts/metrics';
import Notice from '../../Notice.vue';
import { formatCount } from '../../format.ts';
import { usePeriod, useRefreshStatus } from '../../frame.ts';
import { PRODUCT_PRESETS } from '../../time-range.ts';
import { EmptyState, PageSection, Stat, Stats, TableScroll } from '../../ui';
import { formatSpan } from './acquisition-days.ts';
import { REFRESH_MS, useRoomCreation } from './use-acquisition.ts';

const labels: Record<RoomCreationReport['buttons'][number]['button'], string> = {
  site_cta: 'Сайт: «Создать комнату»',
  guest_home: 'Главная для гостей',
  permanent_room_offer: 'Предложение постоянной комнаты',
  lobby: 'Лобби',
  mobile_start: 'Телефон: стартовый экран',
  room_start: 'Стартовый экран комнаты',
  unknown: 'Неизвестная кнопка'
};
const columns = [
  { key: 'total', label: 'Всего' },
  { key: 'account', label: 'С аккаунтом' },
  { key: 'guest', label: 'Гости' },
  { key: 'permanent', label: 'Постоянные' },
  { key: 'temporary', label: 'Временные' }
] as const;
const range = usePeriod({ section: 'acquisition', presets: PRODUCT_PRESETS });
const { data, failure, busy, loadedAt, reload } = useRoomCreation(range);
useRefreshStatus(() => ({ at: loadedAt.value, everyMs: REFRESH_MS, busy: busy.value, reload }));

const buttons = computed(() => data.value?.buttons.toSorted((left, right) => right.total - left.total) ?? []);
const note = computed(() => {
  const since = data.value?.trackingSince;
  return since ? `Учёт с ${formatSpan(since, since)} (МСК).` : undefined;
});
</script>

<template>
  <Notice v-if="failure && !data" :failure="failure" @retry="reload" />
  <p v-else-if="!data" aria-busy="true" class="admin-metric-note">Загружаем статистику создания комнат…</p>
  <PageSection v-else title="Какой кнопкой создают комнаты" :note="note">
    <template v-if="data.counts">
      <Stats label="Созданные комнаты за период">
        <Stat v-for="column in columns" :key="column.key" :label="column.label">
          {{ formatCount(data.counts[column.key]) }}
        </Stat>
      </Stats>
      <TableScroll variant="plain" label="Созданные комнаты по кнопкам">
        <table class="admin-data-table">
          <thead>
            <tr>
              <th scope="col">Кнопка</th>
              <th v-for="column in columns" :key="column.key" scope="col" class="admin-data-table__num">
                {{ column.label }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="button in buttons" :key="button.button">
              <th scope="row">{{ labels[button.button] }}</th>
              <td v-for="column in columns" :key="column.key" class="admin-data-table__num">
                {{ formatCount(button[column.key]) }}
              </td>
            </tr>
          </tbody>
        </table>
      </TableScroll>
      <p v-if="data.days[0]?.total === null" class="admin-metric-note">В начале периода данные недоступны.</p>
    </template>
    <EmptyState v-else compact title="Нет данных за этот период" />
  </PageSection>
</template>
