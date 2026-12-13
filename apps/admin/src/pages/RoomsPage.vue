<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import { fetchLiveRooms, fetchStaticRooms } from '../api/admin.ts';
import { formatCount } from '../format.ts';
import { useRefreshStatus } from '../frame.ts';
import { Pill, Section, Stat, Stats, useSectionState } from '../ui';
import { useAdminResource } from '../use-admin-resource.ts';
import type { HistoryRoom } from './rooms/history-room.ts';
import StaticRooms from './rooms/StaticRooms.vue';
import { FIRST_STATIC_VIEW, type StaticRoomsView } from './rooms/static-rooms.ts';

const SLOW_REFRESH_MS = 30_000;
const LIVE_REFRESH_MS = 5000;
const mountedAt = Date.now();
const emit = defineEmits<{ openRoomHistory: [room: HistoryRoom] }>();
const { open: staticExpanded, setOpen: setStaticExpanded } = useSectionState('rooms', 'static');

const staticView = shallowRef<StaticRoomsView>(FIRST_STATIC_VIEW);
const staticRooms = useAdminResource(
  () =>
    fetchStaticRooms({
      filter: staticView.value.filter,
      sort: staticView.value.sort,
      page: String(staticView.value.page),
      ...(staticView.value.q ? { q: staticView.value.q } : {})
    }),
  [staticView],
  {
    failureText: 'Не удалось загрузить постоянные комнаты',
    refreshMs: () => (staticExpanded.value ? SLOW_REFRESH_MS : undefined)
  }
);
const staticCounts = computed(() => staticRooms.data.value?.counts ?? null);
const live = useAdminResource(fetchLiveRooms, [], {
  failureText: 'Не удалось загрузить комнаты',
  refreshMs: LIVE_REFRESH_MS
});
const liveCount = computed(
  () => live.data.value?.rooms.filter((room) => room.kind !== 'widget' && room.isStatic).length
);
useRefreshStatus(() => ({
  at: live.loadedAt.value,
  everyMs: LIVE_REFRESH_MS,
  busy: live.busy.value,
  reload: () => {
    staticRooms.reload();
    live.reload();
  }
}));
</script>

<template>
  <Stats label="Главное о комнатах" class="admin-stats--figures">
    <Stat
      label="Постоянных комнат"
      :note="staticCounts ? `${formatCount(staticCounts.active)} активных за неделю` : undefined"
    >
      {{ staticCounts ? formatCount(staticCounts.all) : '…' }}
    </Stat>
    <Stat label="Сейчас в звонке" dot="success">{{ liveCount === undefined ? '—' : formatCount(liveCount) }}</Stat>
  </Stats>

  <Section
    id="static"
    :open="staticExpanded"
    page="rooms"
    title="Постоянные комнаты"
    @update:open="setStaticExpanded($event ?? true)"
  >
    <template #summary
      ><Pill v-if="staticCounts">{{ formatCount(staticCounts.all) }}</Pill></template
    >
    <template #link>цифры за 30 дней</template>
    <StaticRooms
      :page="staticRooms.data.value"
      :failure="staticRooms.failure.value"
      :busy="staticRooms.busy.value"
      :view="staticView"
      :now="staticRooms.heardAt.value ?? mountedAt"
      @change="staticView = $event"
      @retry="staticRooms.reload"
      @show-history="(room) => emit('openRoomHistory', { id: room.id, name: room.name })"
    />
  </Section>
</template>
