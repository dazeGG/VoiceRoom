<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { ArrowUpRight, ChevronLeft, ChevronRight, X } from '@lucide/vue';
import {
  VOICE_HISTORY_KEEP_DAYS,
  type LiveRoom,
  type RoomCall,
  type RoomCallsQuery
} from '@voiceroom/shared/contracts/admin';
import { fetchLiveRooms, fetchOverview, fetchRoomCalls } from '../api/admin.ts';
import { formatClock, formatCount, formatDuration, formatHours, formatPeople, plural } from '../format.ts';
import { useRefreshStatus } from '../frame.ts';
import Notice from '../Notice.vue';
import ServerRegionPicker from '../ui/ServerRegionPicker.vue';
import type { RegionSelection } from '../ui/server-region.ts';
import { useCan } from '../staff.store.ts';
import type { CallRef } from '../tabs.ts';
import { useAdminResource } from '../use-admin-resource.ts';
import { Button, Callout, EmptyState, Panel, Pill, Section, SegmentControl, Stat, Stats, useSectionState } from '../ui';
import CallList from './rooms/CallList.vue';
import CallFilters from './rooms/CallFilters.vue';
import type { CallOriginFilters, OriginPick } from './rooms/call-filters.ts';
import CallPeople from './rooms/CallPeople.vue';
import DayPicker from './rooms/DayPicker.vue';
import { shiftDay, startOfDay } from './rooms/days.ts';
import DayTimeline from './rooms/DayTimeline.vue';
import type { HistoryRoom } from './rooms/history-room.ts';
import LiveCalls from './rooms/LiveCalls.vue';

const REFRESH_MS = 5000;
const SLOW_REFRESH_MS = 30_000;
/** A day's timeline follows the pages up to this many; a busier day shows its latest calls. */
const TIMELINE_PAGES = 10;

type HistoryView = 'calls' | 'timeline';

const startOfToday = () => startOfDay(Date.now());

const formatGuests = (count: number) => `${formatCount(count)} ${plural(count, ['гость', 'гостя', 'гостей'])}`;

/** Adds or removes one value of a set, as a new set. */
function toggled(set: ReadonlySet<string>, value: string): Set<string> {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
}

/** What the history asks for: a view, one room or all, and in the list a page. */
interface HistoryQuery {
  filters: CallOriginFilters;
  view: HistoryView;
  room: HistoryRoom | null;
  // The cursor each page opens with, the first one's empty; the API pages by
  // cursor, so a page already passed is only reached again through its own.
  cursors: (string | undefined)[];
  index: number;
  /** The midnight of the day the timeline shows. */
  dayStart: number;
  region: RegionSelection;
}

/** What it answered, under the room it was asked for: the filter changes with its answer, so the chip never stands over another room's calls. */
type HistoryAnswer =
  | {
      view: 'calls';
      region: RegionSelection;
      filters: CallOriginFilters;
      room: HistoryRoom | null;
      keepDays: number;
      calls: RoomCall[];
      cursors: (string | undefined)[];
      index: number;
    }
  | {
      view: 'timeline';
      region: RegionSelection;
      filters: CallOriginFilters;
      room: HistoryRoom | null;
      keepDays: number;
      calls: RoomCall[];
      dayStart: number;
    };

const firstPage = (
  view: HistoryView,
  room: HistoryRoom | null,
  dayStart = startOfToday(),
  filters: CallOriginFilters = {},
  region: RegionSelection = 'all'
): HistoryQuery => ({
  filters,
  view,
  room,
  cursors: [undefined],
  index: 0,
  dayStart,
  region
});

async function fetchHistory({
  view,
  room,
  cursors,
  index,
  dayStart,
  filters,
  region
}: HistoryQuery): Promise<HistoryAnswer> {
  const scope = {
    ...filters,
    ...(room ? { roomId: room.id } : {}),
    ...(region === 'all' ? {} : { region })
  };
  if (view === 'calls') {
    const after = index > 0 ? cursors[index] : undefined;
    const query: RoomCallsQuery = { ...scope, ...(after ? { after } : {}) };
    const page = await fetchRoomCalls(query);
    const next = [...cursors.slice(0, index + 1), ...(page.next ? [page.next] : [])];
    return { view, filters, room, region, keepDays: page.keepDays, calls: page.calls, cursors: next, index };
  }
  // Every call of the day, following the pages.
  const from = dayStart;
  const span = { ...scope, from: String(from), to: String(shiftDay(from, 1)) };
  const calls: RoomCall[] = [];
  let after: string | null = null;
  let keepDays = 0;
  for (let page = 0; page < TIMELINE_PAGES; page += 1) {
    const answer = await fetchRoomCalls({ ...span, ...(after ? { after } : {}) });
    calls.push(...answer.calls);
    keepDays = answer.keepDays;
    after = answer.next;
    if (!after) break;
  }
  return { view, filters, room, keepDays, calls, dayStart: from, region };
}

const props = defineProps<{ focusRoom?: HistoryRoom | null }>();
const emit = defineEmits<{ openAccount: [accountId: string]; openCall: [call: CallRef]; clearRoomHistory: [] }>();
const live = useAdminResource(fetchLiveRooms, [], {
  failureText: 'Не удалось загрузить комнаты',
  refreshMs: REFRESH_MS
});
const rooms = computed(() => live.data.value?.rooms ?? null);
const liveRegion = ref<RegionSelection>('all');
const regionalLive = useAdminResource(
  async () => {
    const region = liveRegion.value;
    if (region === 'all') return null;
    return { region, rooms: (await fetchLiveRooms({ region })).rooms };
  },
  [liveRegion],
  { failureText: 'Не удалось загрузить звонки', refreshMs: () => (liveRegion.value === 'all' ? undefined : REFRESH_MS) }
);
const visibleRooms = computed(() => {
  if (liveRegion.value === 'all') return rooms.value;
  const answer = regionalLive.data.value;
  return answer?.region === liveRegion.value ? answer.rooms : null;
});
const liveFailure = computed(() => (liveRegion.value === 'all' ? live.failure.value : regionalLive.failure.value));
const visibleRoomCount = computed(() => {
  const count = visibleRooms.value?.length ?? 0;
  return `${formatCount(count)} ${plural(count, ['комната', 'комнаты', 'комнат'])}`;
});
const visiblePeople = computed(() => visibleRooms.value?.reduce((count, room) => count + room.peers.length, 0) ?? 0);
function reloadLive(): void {
  live.reload();
  if (liveRegion.value !== 'all') regionalLive.reload();
}
const mountedAt = Date.now();
const now = computed(() => live.heardAt.value ?? mountedAt);
const openLive = shallowRef<ReadonlySet<string>>(new Set());
const openCalls = shallowRef<ReadonlySet<string>>(new Set());
const liveSection = useTemplateRef<{ section: HTMLElement | null }>('liveSection');
const historySection = useTemplateRef<{ section: HTMLElement | null }>('historySection');
// Keep the saved section state from before calls moved out of the Rooms page.
const { open: liveExpanded, setOpen: setLiveExpanded } = useSectionState('rooms', 'live');
const { open: historyExpanded, setOpen: setHistoryExpanded } = useSectionState('rooms', 'history');

const canStats = useCan('stats.view');
const canOrigin = useCan('origin.view');
const overview = useAdminResource(() => (canStats.value ? fetchOverview() : Promise.resolve(null)), [canStats], {
  failureText: 'Не удалось загрузить обзор',
  refreshMs: SLOW_REFRESH_MS
});
const today = computed(() => overview.data.value?.today);
const historyQuery = shallowRef(firstPage('calls', props.focusRoom ?? null));
const {
  data: historyAnswer,
  failure: historyFailure,
  busy: historyBusy,
  reload: reloadHistory
} = useAdminResource(() => fetchHistory(historyQuery.value), [historyQuery], {
  failureText: 'Не удалось загрузить историю'
});
const shown = computed(() => {
  const answer = historyAnswer.value;
  return answer?.region === historyQuery.value.region ? answer : null;
});
const view = computed(() => historyQuery.value.view);
const historyRoom = computed(() => shown.value?.room ?? null);
const callsPage = computed(() => (shown.value?.view === 'calls' ? shown.value : null));
const day = computed(() => (shown.value?.view === 'timeline' ? shown.value : null));
const picked = ref<string | null>(null);

function showCallsPage(index: number): void {
  const answer = callsPage.value;
  if (answer) {
    historyQuery.value = {
      filters: answer.filters,
      view: 'calls',
      room: answer.room,
      cursors: answer.cursors,
      index,
      dayStart: historyQuery.value.dayStart,
      region: historyQuery.value.region
    };
  }
}

function scrollToHistory(): void {
  void nextTick(() => historySection.value?.section?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }));
}

function showRoomHistory(room: HistoryRoom | null, scroll = false): void {
  picked.value = null;
  historyQuery.value = firstPage(
    view.value,
    room,
    historyQuery.value.dayStart,
    historyQuery.value.filters,
    historyQuery.value.region
  );
  if (room) setHistoryExpanded(true);
  if (scroll) scrollToHistory();
}

function clearRoomHistory(): void {
  if (props.focusRoom) emit('clearRoomHistory');
  showRoomHistory(null);
}

function showFilters(filters: CallOriginFilters, scroll = false): void {
  picked.value = null;
  historyQuery.value = firstPage(
    view.value,
    historyQuery.value.room,
    historyQuery.value.dayStart,
    filters,
    historyQuery.value.region
  );
  if (filters.ipKey || filters.clientId) {
    setHistoryExpanded(true);
    if (scroll) scrollToHistory();
  }
}

const historyPick = computed<OriginPick | undefined>(() =>
  canOrigin.value ? { filters: historyQuery.value.filters, onChange: showFilters } : undefined
);
const livePick = computed<OriginPick | undefined>(() =>
  canOrigin.value
    ? { filters: historyQuery.value.filters, onChange: (filters) => showFilters(filters, true) }
    : undefined
);

const historyViews: { value: HistoryView; label: string }[] = [
  { value: 'calls', label: 'Звонки' },
  { value: 'timeline', label: 'Лента дня' }
];

function changeView(next: HistoryView): void {
  picked.value = null;
  historyQuery.value = firstPage(
    next,
    historyQuery.value.room,
    historyQuery.value.dayStart,
    historyQuery.value.filters,
    historyQuery.value.region
  );
}

function changeHistoryRegion(region: RegionSelection): void {
  picked.value = null;
  const { view, room, dayStart, filters } = historyQuery.value;
  historyQuery.value = firstPage(view, room, dayStart, filters, region);
}
function showDay(dayStart: number): void {
  picked.value = null;
  historyQuery.value = firstPage(
    'timeline',
    historyQuery.value.room,
    dayStart,
    historyQuery.value.filters,
    historyQuery.value.region
  );
}

function reload(): void {
  reloadLive();
  reloadHistory();
}
useRefreshStatus(() => ({
  at: live.loadedAt.value,
  everyMs: REFRESH_MS,
  busy: live.busy.value || (liveRegion.value !== 'all' && regionalLive.busy.value),
  reload
}));

function openLiveRoom(roomId: string): void {
  openLive.value = new Set(openLive.value).add(roomId);
}

onMounted(() => {
  if (props.focusRoom) {
    setHistoryExpanded(true);
    scrollToHistory();
  }
});
watch(
  () => props.focusRoom,
  (room) => {
    if (room || historyQuery.value.room) showRoomHistory(room ?? null, Boolean(room));
  }
);

const peopleInVoice = computed(() => (rooms.value ?? []).reduce((count, room) => count + room.peers.length, 0));
const widgetRooms = computed(() => (rooms.value ?? []).filter((room) => room.kind === 'widget'));
const widgetGuests = computed(() => widgetRooms.value.reduce((count, room) => count + room.peers.length, 0));
const livePeers = computed(() => (rooms.value ?? []).flatMap((room) => room.peers));
const bad = computed(() => livePeers.value.filter((peer) => peer.network === 'bad').length);
const unstable = computed(() => livePeers.value.filter((peer) => peer.network === 'unstable').length);
const troubleTone = computed(() => (bad.value ? 'danger' : unstable.value ? 'warning' : undefined));
const roomsCount = computed(() => {
  const count = rooms.value?.length ?? 0;
  return `${formatCount(count)} ${plural(count, ['комната', 'комнаты', 'комнат'])}`;
});
const pageIndex = computed(() => callsPage.value?.index ?? 0);
const hasNextPage = computed(() =>
  callsPage.value ? callsPage.value.cursors.length > callsPage.value.index + 1 : false
);
const pickedCall = computed(() => day.value?.calls.find((call) => call.id === picked.value) ?? null);
const localToday = computed(() => startOfDay(now.value));
const dayIsToday = computed(() => !day.value || day.value.dayStart === localToday.value);
const timelineLive = computed(() => {
  const filters = day.value?.filters;
  const region = day.value?.region;
  return dayIsToday.value
    ? (rooms.value ?? []).filter(
        (room) =>
          (!region || region === 'all' || room.mediaRegion === region) &&
          (!historyRoom.value || room.roomId === historyRoom.value.id) &&
          room.peers.some(
            (peer) =>
              (!filters?.clientId || (peer.clientId ?? peer.guestId) === filters.clientId) &&
              (!filters?.ipKey || peer.ipKey === filters.ipKey)
          )
      )
    : [];
});
const historyUnavailable = computed(() => (view.value === 'calls' ? !callsPage.value : !day.value));

function openTimelineRoom(room: LiveRoom): void {
  if (liveRegion.value !== 'all' && liveRegion.value !== room.mediaRegion) liveRegion.value = 'all';
  setLiveExpanded(true);
  openLiveRoom(room.roomId);
  liveSection.value?.section?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
}
</script>

<template>
  <Stats label="Главное о звонках">
    <Stat label="В звонках" :note="rooms ? roomsCount : undefined" dot="success">{{
      rooms ? formatPeople(peopleInVoice) : '…'
    }}</Stat>
    <Stat
      label="Связь хуже нормы"
      :tone="troubleTone"
      :dot="troubleTone"
      :note="rooms ? `${formatCount(bad)} плохо · ${formatCount(unstable)} нестабильно` : undefined"
    >
      {{ rooms ? formatPeople(bad + unstable) : '…' }}
    </Stat>
    <Stat
      v-if="today?.calls !== undefined"
      label="Звонков сегодня"
      :note="`${formatCount(today.calls)} завершены · ${formatCount(rooms?.length ?? 0)} идут`"
    >
      {{ formatCount(today.calls + (rooms?.length ?? 0)) }}
    </Stat>
    <Stat v-if="today" label="Часов в войсе сегодня" note="минуты всех участников">{{
      formatHours(today.voiceMinutes / 60)
    }}</Stat>
    <Stat
      v-if="today?.widgetCalls !== undefined"
      label="Из виджетов сегодня"
      dot="info"
      :note="`${formatCount(widgetRooms.length)} ${plural(widgetRooms.length, ['идёт', 'идут', 'идут'])} · ${formatGuests((today.widgetGuests ?? 0) + widgetGuests)}`"
    >
      {{ formatCount(today.widgetCalls + widgetRooms.length) }}
    </Stat>
  </Stats>

  <Section id="live" ref="liveSection" v-model:open="liveExpanded" page="rooms" title="Сейчас в звонках">
    <template #summary
      ><Pill v-if="visibleRooms?.length" tone="success" dot
        >{{ visibleRoomCount }} · {{ formatPeople(visiblePeople) }}</Pill
      ></template
    >
    <template #link>
      <ServerRegionPicker :value="liveRegion" label="Сервер текущих звонков" @change="liveRegion = $event" />
    </template>
    <Notice v-if="liveFailure && !visibleRooms" :failure="liveFailure" @retry="reloadLive" />
    <template v-else>
      <Callout v-if="liveFailure" :title="liveFailure.message" tone="danger" role="alert" />
      <Panel flush>
        <p v-if="!visibleRooms" class="admin-rooms-loading" aria-busy="true">Загружаем…</p>
        <EmptyState v-else-if="!visibleRooms.length" title="Сейчас никто не в звонке" compact />
        <LiveCalls
          v-else
          :rooms="visibleRooms"
          show-region
          :now="now"
          :open="openLive"
          :pick="livePick"
          show-history
          @toggle="(roomId) => (openLive = toggled(openLive, roomId))"
          @show-history="(room) => showRoomHistory({ id: room.roomId, name: room.name }, true)"
          @open-call="(room) => emit('openCall', { kind: 'live', roomId: room.roomId })"
          @open-account="emit('openAccount', $event)"
        />
      </Panel>
    </template>
  </Section>

  <Section id="history" ref="historySection" v-model:open="historyExpanded" page="rooms" title="История звонков">
    <template #summary>
      <CallFilters v-if="canOrigin && shown" :filters="shown.filters" @change="showFilters" />
      <Button
        v-if="historyRoom"
        size="sm"
        variant="soft"
        :aria-label="`${historyRoom.name || historyRoom.id} Показать все комнаты`"
        @click="clearRoomHistory"
        >{{ historyRoom.name || historyRoom.id }} <X aria-hidden="true"
      /></Button>
    </template>
    <template #link>
      <div class="admin-history__views">
        <ServerRegionPicker :value="historyQuery.region" label="Сервер истории звонков" @change="changeHistoryRegion" />
        <DayPicker
          v-if="view === 'timeline'"
          :day-start="historyQuery.dayStart"
          :today="localToday"
          :keep-days="shown?.keepDays || VOICE_HISTORY_KEEP_DAYS"
          @change="showDay"
        />
        <!-- @vue-generic {HistoryView} -->
        <SegmentControl
          :value="view"
          :options="historyViews"
          v-bind="{ ariaLabel: 'Вид истории' }"
          size="sm"
          @change="changeView"
        />
      </div>
    </template>

    <Notice v-if="historyFailure && historyUnavailable" :failure="historyFailure" @retry="reloadHistory" />
    <Panel v-else-if="!shown || (historyUnavailable && historyBusy)">
      <p class="admin-rooms-loading" aria-busy="true">Загружаем…</p>
    </Panel>
    <template v-else>
      <Callout v-if="historyFailure" :title="historyFailure.message" tone="danger" role="alert" />
      <template v-if="view === 'calls'">
        <Panel v-if="!callsPage?.calls.length"><EmptyState title="Завершённых звонков пока нет" compact /></Panel>
        <template v-else>
          <CallList
            :calls="callsPage.calls"
            :now="now"
            :open="openCalls"
            :pick="historyPick"
            filter-room
            show-region
            @toggle="(callId) => (openCalls = toggled(openCalls, callId))"
            @filter-room="(call) => showRoomHistory({ id: call.roomId, name: call.roomName || null })"
            @open-call="(call) => emit('openCall', { kind: 'finished', callId: call.id })"
            @open-account="emit('openAccount', $event)"
          />
          <nav v-if="pageIndex > 0 || hasNextPage" class="admin-history__pager" aria-label="Страницы истории">
            <Button
              variant="outline"
              size="sm"
              :disabled="historyBusy || pageIndex === 0"
              @click="showCallsPage(pageIndex - 1)"
            >
              <template #icon><ChevronLeft aria-hidden="true" /></template>Назад
            </Button>
            <span class="admin-rooms-quiet" aria-current="page">Страница {{ pageIndex + 1 }}</span>
            <Button
              variant="outline"
              size="sm"
              :disabled="historyBusy || !hasNextPage"
              @click="showCallsPage(pageIndex + 1)"
            >
              Дальше <ChevronRight aria-hidden="true" />
            </Button>
          </nav>
        </template>
      </template>
      <template v-else>
        <Panel flush>
          <EmptyState
            v-if="!day || (!day.calls.length && !timelineLive.length)"
            compact
            :title="dayIsToday ? 'Сегодня звонков не было' : 'В этот день звонков не было'"
          />
          <DayTimeline
            v-else
            :day-start="day.dayStart"
            :now="now"
            :calls="day.calls"
            :live="timelineLive"
            :selected-id="picked"
            @select="(call) => (picked = picked === call.id ? null : call.id)"
            @open-live="openTimelineRoom"
          />
        </Panel>
        <Panel
          v-if="pickedCall"
          flush
          :title="`${pickedCall.roomName || pickedCall.roomId} · ${formatClock(pickedCall.startedAt)}–${formatClock(pickedCall.endedAt)}`"
        >
          <template #aside>
            <span class="admin-history__picked">
              {{ formatDuration(pickedCall.endedAt - pickedCall.startedAt) }}
              <Button
                size="sm"
                variant="plain"
                @click="pickedCall && emit('openCall', { kind: 'finished', callId: pickedCall.id })"
              >
                Подробно о звонке <ArrowUpRight aria-hidden="true" />
              </Button>
            </span>
          </template>
          <div class="admin-rooms-scroll" role="region" aria-label="Таблица участников" tabindex="0">
            <CallPeople :call="pickedCall" :pick="historyPick" @open-account="emit('openAccount', $event)" />
          </div>
        </Panel>
      </template>
    </template>
    <p v-if="shown?.keepDays" class="admin-history__foot">
      Комната, имена гостей и откуда заходили хранятся {{ shown.keepDays }} дней, потом у звонка остаётся только время
      для статистики.
    </p>
  </Section>
</template>
