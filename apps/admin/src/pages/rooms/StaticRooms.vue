<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import { History, Search } from '@lucide/vue';
import type {
  StaticRoomRow,
  StaticRooms as StaticRoomsPage,
  StaticRoomsFilter,
  StaticRoomsSort
} from '@voiceroom/shared/contracts/admin';
import { formatAgo, formatCount, formatMinutes, formatNumericDate } from '../../format.ts';
import type { LoadFailure } from '../../load-failure.ts';
import Notice from '../../Notice.vue';
import {
  Button,
  Callout,
  IconButton,
  Pill,
  RoomAvatar,
  SegmentControl,
  Select,
  TableScroll,
  TextField
} from '../../ui';
import QualityCell from './QualityCell.vue';
import type { StaticRoomsView } from './static-rooms.ts';

const SEARCH_DELAY_MS = 250;

const FILTERS: readonly { value: StaticRoomsFilter; label: string }[] = [
  { value: 'all', label: 'Все' },
  { value: 'active', label: 'Активные за неделю' },
  { value: 'trouble', label: 'Со связью хуже нормы' },
  { value: 'quiet', label: 'Пустуют 30+ дней' }
];

const SORTS: readonly { value: StaticRoomsSort; label: string }[] = [
  { value: 'lastCall', label: 'По последнему звонку' },
  { value: 'voice', label: 'По часам в войсе' },
  { value: 'members', label: 'По участникам' },
  { value: 'quality', label: 'По качеству связи' },
  { value: 'created', label: 'По дате создания' }
];

/** Nobody in it and no call for 30 days: the same line the filter draws. */
function isQuiet(room: StaticRoomRow, now: number): boolean {
  return !room.live && (room.lastCallAt === null || now - room.lastCallAt >= 30 * 24 * 60 * 60_000);
}

const props = defineProps<{
  page: StaticRoomsPage | null;
  failure: LoadFailure | null;
  busy: boolean;
  view: StaticRoomsView;
  now: number;
}>();
const emit = defineEmits<{ change: [view: StaticRoomsView]; retry: []; showHistory: [room: StaticRoomRow] }>();
const typed = ref(props.view.q);
let searchTimer: number | undefined;
onBeforeUnmount(() => window.clearTimeout(searchTimer));

function typeQuery(value: string): void {
  typed.value = value;
  window.clearTimeout(searchTimer);
  const q = value.trim();
  if (q !== props.view.q) {
    searchTimer = window.setTimeout(() => emit('change', { ...props.view, q, page: 1 }), SEARCH_DELAY_MS);
  }
}

function chooseSort(value: string): void {
  const sort = SORTS.find((option) => option.value === value)?.value;
  if (sort) emit('change', { ...props.view, sort, page: 1 });
}

const filters = computed(() =>
  FILTERS.map((filter) => ({
    ...filter,
    ...(props.page ? { count: props.page.counts[filter.value] } : {})
  }))
);
const sortOptions = [...SORTS];
const lastPage = computed(() => (props.page ? Math.max(1, Math.ceil(props.page.total / props.page.pageSize)) : 1));
const shownFrom = computed(() =>
  props.page && props.page.total ? (props.page.page - 1) * props.page.pageSize + 1 : 0
);
const shownTo = computed(() => (props.page ? Math.min(props.page.total, props.page.page * props.page.pageSize) : 0));
</script>

<template>
  <div class="admin-static__toolbar">
    <TextField
      type="search"
      size="sm"
      placeholder="Название, код или владелец"
      aria-label="Поиск комнаты"
      :maxlength="100"
      :model-value="typed"
      @update:model-value="typeQuery"
    >
      <template #leading><Search aria-hidden="true" /></template>
    </TextField>
    <!-- @vue-generic {StaticRoomsFilter} -->
    <SegmentControl
      v-bind="{ ariaLabel: 'Показать комнаты' }"
      size="sm"
      :value="view.filter"
      :options="filters"
      @change="(filter) => emit('change', { ...view, filter, page: 1 })"
    />
    <div class="admin-static__sort">
      <span>Сортировка</span
      ><Select
        label="Сортировка"
        size="sm"
        flip
        :model-value="view.sort"
        :options="sortOptions"
        @value-change="chooseSort"
      />
    </div>
  </div>
  <Notice v-if="failure && !page" :failure="failure" @retry="emit('retry')" />
  <template v-else>
    <Callout v-if="failure" :title="failure.message" tone="danger" role="alert" />
    <p v-if="!page" class="admin-rooms-loading" aria-busy="true">Загружаем…</p>
    <p v-else-if="!page.rooms.length" class="admin-rooms-empty">Таких комнат нет</p>
    <TableScroll v-else variant="plain" label="Таблица постоянных комнат">
      <table class="admin-data-table admin-static" aria-label="Постоянные комнаты">
        <thead>
          <tr>
            <th scope="col">Комната</th>
            <th scope="col">Владелец</th>
            <th scope="col" class="admin-data-table__num">Участников</th>
            <th scope="col" class="admin-data-table__num">Звонков</th>
            <th scope="col" class="admin-data-table__num">В войсе</th>
            <th scope="col">Последний звонок</th>
            <th scope="col">Связь в звонках</th>
            <th scope="col">Создана</th>
            <th scope="col" aria-label="История" />
          </tr>
        </thead>
        <tbody>
          <tr v-for="room in page.rooms" :key="room.id">
            <td>
              <div class="admin-static__room">
                <RoomAvatar :room-id="room.id" :name="room.name" :src="room.avatarUrl" />
                <span class="admin-static__room-text">
                  <span class="admin-static__room-name">{{ room.name }}</span>
                  <span class="admin-static__room-code admin-rooms-mono">{{ room.id }}</span>
                </span>
                <Pill v-if="room.live" tone="success" dot compact>в звонке</Pill>
                <Pill v-else-if="isQuiet(room, now)" compact>пустует</Pill>
              </div>
            </td>
            <td class="admin-static__owner admin-rooms-mono">{{ room.owner ? '@' + room.owner.login : '—' }}</td>
            <td class="admin-data-table__num">{{ formatCount(room.members) }}</td>
            <td class="admin-data-table__num">{{ formatCount(room.calls30d) }}</td>
            <td class="admin-data-table__num">{{ formatMinutes(room.voiceMinutes30d) }}</td>
            <td class="admin-static__last" :class="{ 'admin-static__last--live': room.live }">
              {{ room.live ? 'сейчас' : room.lastCallAt === null ? '—' : formatAgo(room.lastCallAt, now) }}
            </td>
            <td><QualityCell :quality="room.quality30d" long none="нет звонков" /></td>
            <td>{{ formatNumericDate(room.createdAt) }}</td>
            <td>
              <IconButton
                :label="`История звонков: ${room.name}`"
                :size="28"
                title="История звонков комнаты"
                @click="emit('showHistory', room)"
                ><History aria-hidden="true"
              /></IconButton>
            </td>
          </tr>
        </tbody>
      </table>
    </TableScroll>
    <footer v-if="page && page.total > 0" class="admin-static__foot">
      <span
        >Показано {{ formatCount(shownFrom) }}–{{ formatCount(shownTo) }} из {{ formatCount(page.total)
        }}{{ busy ? ' · обновляем…' : '' }}</span
      >
      <nav v-if="lastPage > 1" class="admin-static__pages" aria-label="Страницы комнат">
        <Button size="sm" :disabled="view.page <= 1 || busy" @click="emit('change', { ...view, page: view.page - 1 })"
          >Назад</Button
        >
        <Button
          size="sm"
          :disabled="view.page >= lastPage || busy"
          @click="emit('change', { ...view, page: view.page + 1 })"
          >Дальше</Button
        >
      </nav>
    </footer>
  </template>
</template>
