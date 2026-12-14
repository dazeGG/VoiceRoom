<script setup lang="ts">
import { computed } from 'vue';
import { fetchLiveRooms, fetchOverview, fetchProductStats, fetchRoomCalls, fetchSystemStats } from '../api/admin.ts';
import { fetchAcquisition, fetchMetrics } from '../api/metrics.ts';
import { formatCount } from '../format.ts';
import { useRefreshStatus } from '../frame.ts';
import Notice from '../Notice.vue';
import { useCan } from '../staff.store.ts';
import type { AdminTab, CallRef } from '../tabs.ts';
import { moscowDay, PRODUCT_PRESETS, productQuery } from '../time-range.ts';
import { SERVER_REGIONS } from '../ui/server-region.ts';
import { useAdminResource } from '../use-admin-resource.ts';
import OverviewAttention from './overview/OverviewAttention.vue';
import OverviewGroups from './overview/OverviewGroups.vue';
import OverviewLive from './overview/OverviewLive.vue';
import OverviewServer from './overview/OverviewServer.vue';
import OverviewToday from './overview/OverviewToday.vue';
import OverviewWeek from './overview/OverviewWeek.vue';
import { weekKeys } from './overview/overview-week.ts';

const REFRESH_MS = 30_000;
const LIVE_REFRESH_MS = 5000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const emit = defineEmits<{
  openReports: [];
  openTab: [tab: AdminTab, view?: string];
  openAccount: [accountId: string];
  openCall: [call: CallRef];
}>();
const canReview = useCan('reports.review');
const canRooms = useCan('rooms.view');
const dashboard = useAdminResource(fetchOverview, [], {
  failureText: 'Не удалось загрузить обзор',
  refreshMs: REFRESH_MS
});
/** The fourteen finished days before today: this week and the one before it. */
const finishedDays = () => {
  const now = Date.now();
  return { from: moscowDay(now - 14 * DAY), to: moscowDay(now - DAY) };
};
const product = useAdminResource(() => fetchProductStats(finishedDays()), [], {
  failureText: 'Не удалось загрузить статистику',
  refreshMs: REFRESH_MS
});
const metrics = useAdminResource(
  () => fetchMetrics(productQuery({ kind: 'preset', id: '14d' }, PRODUCT_PRESETS, Date.now())),
  [],
  { failureText: 'Не удалось загрузить продуктовые метрики', refreshMs: 300_000, refreshOnFocus: true }
);
// Visits are an extra: the chart gets them when the site report has a value for each day, and goes without otherwise.
const site = useAdminResource(() => fetchAcquisition(finishedDays()), [], {
  failureText: 'Статистика сайта недоступна',
  refreshMs: 300_000
});
const system = useAdminResource(
  () => {
    const to = Date.now();
    return fetchSystemStats({ from: String(to - HOUR), to: String(to) });
  },
  [],
  { failureText: 'Не удалось загрузить данные сервера', refreshMs: REFRESH_MS }
);
const live = useAdminResource(() => (canRooms.value ? fetchLiveRooms() : Promise.resolve(null)), [canRooms], {
  failureText: 'Не удалось загрузить звонки',
  refreshMs: LIVE_REFRESH_MS
});
const recent = useAdminResource(() => (canRooms.value ? fetchRoomCalls({}) : Promise.resolve(null)), [canRooms], {
  failureText: 'Не удалось загрузить звонки',
  refreshMs: REFRESH_MS
});

function reload(): void {
  dashboard.reload();
  product.reload();
  metrics.reload();
  site.reload();
  system.reload();
  live.reload();
  recent.reload();
}
useRefreshStatus(() => ({ at: dashboard.loadedAt.value, everyMs: REFRESH_MS, busy: dashboard.busy.value, reload }));

const now = computed(() => dashboard.heardAt.value ?? Date.now());
const overview = dashboard.data;
const days = computed(() => product.data.value?.days ?? []);
const week = computed(() => (overview.value ? weekKeys(overview.value.today.day) : null));
const sumVoiceHours = (keys: readonly string[]) => {
  const found = days.value.filter((day) => keys.includes(day.day));
  return found.length === keys.length
    ? found.reduce((sum, day) => sum + day.voiceAccountHours + day.voiceGuestHours, 0)
    : null;
};
const yesterdayKey = computed(() => week.value?.current.at(-1) ?? '');
const activeYesterday = computed(
  () => days.value.find((day) => day.day === yesterdayKey.value)?.activeAccounts ?? null
);
const hoursYesterday = computed(() => {
  const minutes = overview.value?.today.voiceMinutesYesterday;
  return minutes === undefined ? sumVoiceHours([yesterdayKey.value]) : minutes / 60;
});
const hoursWeek = computed(() => {
  const minutes = overview.value?.today.voiceMinutesLast7Days;
  if (minutes !== undefined) return minutes / 60;
  return week.value ? sumVoiceHours(week.value.current) : null;
});
/** People in voice by media server, as a quiet addition to the calls of now. */
const regionalPeers = computed(() =>
  overview.value?.liveByRegion
    ?.map(({ region, voicePeers }) => `${SERVER_REGIONS[region].label} ${formatCount(voicePeers)}`)
    .join(' · ')
);
const errors = computed(() => system.data.value?.samples.reduce((sum, sample) => sum + sample.http5xx, 0) ?? null);
</script>

<template>
  <Notice v-if="dashboard.failure.value && !overview" :failure="dashboard.failure.value" @retry="dashboard.reload" />
  <p v-else-if="!overview" class="admin-metric-note" aria-busy="true">Загружаем…</p>
  <div v-else class="admin-overview">
    <OverviewAttention
      :overview="overview"
      :rooms="live.data.value?.rooms ?? null"
      :calls="recent.data.value?.calls ?? null"
      :can-review="canReview"
      :now="now"
      @open-reports="emit('openReports')"
      @open-tab="(...target) => emit('openTab', ...target)"
      @open-account="emit('openAccount', $event)"
      @open-call="emit('openCall', $event)"
    />

    <div class="admin-overview__now" :class="{ 'admin-overview__now--solo': !canRooms }">
      <template v-if="canRooms">
        <OverviewLive
          v-if="live.data.value"
          :rooms="live.data.value.rooms"
          :now="now"
          :by-region="regionalPeers"
          @open-call="emit('openCall', $event)"
          @open-calls="emit('openTab', 'calls')"
        />
        <Notice v-else-if="live.failure.value" :failure="live.failure.value" @retry="live.reload" />
        <p v-else class="admin-metric-note" aria-busy="true">Загружаем звонки…</p>
      </template>
      <OverviewToday
        :overview="overview"
        :active-yesterday="activeYesterday"
        :hours-yesterday="hoursYesterday"
        :hours-week="hoursWeek"
        :show-live-calls="!canRooms"
      />
    </div>

    <OverviewWeek
      :today="overview.today.day"
      :product="product.data.value"
      :failure="product.failure.value"
      :report="metrics.data.value"
      :site="site.data.value"
      @retry="product.reload"
    />
    <OverviewGroups
      :report="metrics.data.value"
      :failed="Boolean(metrics.failure.value)"
      @retry="metrics.reload"
      @open-audience="emit('openTab', 'audience')"
    />
    <OverviewServer :overview="overview" :errors="errors" :now="now" @open-system="emit('openTab', 'system')" />
  </div>
</template>
