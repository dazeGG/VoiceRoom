<script setup lang="ts">
import { computed } from 'vue';
import { fetchLiveRooms, fetchOverview, fetchProductStats, fetchRoomCalls, fetchSystemStats } from '../api/admin.ts';
import { fetchMetrics } from '../api/metrics.ts';
import { formatCount, formatHours, formatPeople, plural } from '../format.ts';
import { useRefreshStatus } from '../frame.ts';
import Notice from '../Notice.vue';
import { useCan } from '../staff.store.ts';
import type { AdminTab, CallRef } from '../tabs.ts';
import { moscowDay, PRODUCT_PRESETS, productQuery } from '../time-range.ts';
import { Button, Pill, Section, Stat, Stats } from '../ui';
import { SERVER_REGIONS } from '../ui/server-region.ts';
import { useAdminResource } from '../use-admin-resource.ts';
import OverviewAttention from './overview/OverviewAttention.vue';
import OverviewDelta from './overview/OverviewDelta.vue';
import OverviewMetrics from './overview/OverviewMetrics.vue';
import OverviewServer from './overview/OverviewServer.vue';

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
const product = useAdminResource(
  () => fetchProductStats(productQuery({ kind: 'preset', id: '14d' }, PRODUCT_PRESETS, Date.now())),
  [],
  { failureText: 'Не удалось загрузить статистику', refreshMs: REFRESH_MS }
);
const metrics = useAdminResource(
  () => fetchMetrics(productQuery({ kind: 'preset', id: '14d' }, PRODUCT_PRESETS, Date.now())),
  [],
  { failureText: 'Не удалось загрузить продуктовые метрики', refreshMs: 300_000, refreshOnFocus: true }
);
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
  system.reload();
  live.reload();
  recent.reload();
}
useRefreshStatus(() => ({ at: dashboard.loadedAt.value, everyMs: REFRESH_MS, busy: dashboard.busy.value, reload }));

const now = computed(() => dashboard.heardAt.value ?? Date.now());
const overview = dashboard.data;
const today = computed(() => overview.value?.today);
const days = computed(() => product.data.value?.days ?? []);
const dayKey = (offset: number) => {
  const day = today.value?.day;
  if (!day) return '';
  return moscowDay(Date.parse(`${day}T00:00:00+03:00`) + offset * DAY);
};
const yesterday = computed(() => days.value.find((day) => day.day === dayKey(-1)));
function daysBetween(from: number, to: number) {
  const start = dayKey(from);
  const end = dayKey(to);
  return days.value.filter((day) => day.day >= start && day.day <= end);
}
const week = computed(() => daysBetween(-6, 0));
const previousWeek = computed(() => daysBetween(-13, -7));
const sumVoiceHours = (days: typeof week.value) =>
  days.reduce((sum, day) => sum + day.voiceAccountHours + day.voiceGuestHours, 0);
const hoursToday = computed(() => (today.value?.voiceMinutes ?? 0) / 60);
const hoursYesterday = computed(() => {
  const minutes = today.value?.voiceMinutesYesterday;
  if (minutes !== undefined) return minutes / 60;
  return yesterday.value ? sumVoiceHours([yesterday.value]) : null;
});
const hoursWeek = computed(() => {
  const minutes = today.value?.voiceMinutesLast7Days;
  if (minutes !== undefined) return minutes / 60;
  return week.value.length === 7 ? sumVoiceHours(week.value) : null;
});
const hoursPreviousWeek = computed(() => (previousWeek.value.length === 7 ? sumVoiceHours(previousWeek.value) : null));
const newThisWeek = computed(() => week.value.reduce((sum, day) => sum + day.newAccounts, 0));
const regionalPeers = computed(() =>
  overview.value?.liveByRegion
    ?.map(({ region, voicePeers }) => `${SERVER_REGIONS[region].label} ${formatCount(voicePeers)}`)
    .join(' · ')
);
const errors = computed(() => system.data.value?.samples.reduce((sum, sample) => sum + sample.http5xx, 0) ?? null);

const hours = (value: number | null) => (value === null ? '—' : formatHours(value));
const roundedHours = (value: number) => Math.round(value * 10) / 10;
const count = (value: number | undefined) => (value === undefined ? '—' : formatCount(value));
</script>

<template>
  <OverviewMetrics :report="metrics.data.value" :failed="Boolean(metrics.failure.value)" @retry="metrics.reload" />
  <Notice v-if="dashboard.failure.value && !overview" :failure="dashboard.failure.value" @retry="dashboard.reload" />
  <p v-else-if="!overview" class="admin-metric-note" aria-busy="true">Загружаем…</p>
  <template v-else>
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

    <section>
      <div class="admin-overview__heading">
        <h2>Сейчас</h2>
        <Button v-if="canRooms" size="sm" variant="plain" @click="emit('openTab', 'calls')">Открыть звонки</Button>
      </div>
      <Stats label="Сейчас">
        <Stat label="В звонках" dot="success">
          {{ formatCount(overview.live.voiceRooms) }}
          {{ plural(overview.live.voiceRooms, ['комната', 'комнаты', 'комнат']) }}
          <template #note>
            {{ formatPeople(overview.live.voicePeers) }}
            <template v-if="regionalPeers"> · {{ regionalPeers }} </template>
          </template>
        </Stat>
        <Stat
          label="Онлайн"
          dot="accent"
          :note="`и ${formatCount(overview.live.guestConnections)} гостевых подключений`"
        >
          {{ formatCount(overview.live.onlineAccounts) }}
        </Stat>
      </Stats>
    </section>

    <section>
      <div class="admin-overview__heading">
        <h2>Часы в войсе</h2>
        <Button size="sm" variant="plain" @click="emit('openTab', 'audience')">Подробнее в «Аудитории»</Button>
      </div>
      <Stats label="Часы в войсе">
        <Stat label="Сегодня" dot="success">
          {{ hours(hoursToday) }}
          <template v-if="hoursYesterday !== null" #note>
            <OverviewDelta
              :current="roundedHours(hoursToday)"
              :previous="roundedHours(hoursYesterday)"
              unit="ч к вчера"
            />
          </template>
        </Stat>
        <Stat label="Вчера">{{ hours(hoursYesterday) }}</Stat>
        <Stat label="За 7 дней">
          {{ hours(hoursWeek) }}
          <template v-if="hoursWeek !== null && hoursPreviousWeek !== null" #note>
            <OverviewDelta
              :current="roundedHours(hoursWeek)"
              :previous="roundedHours(hoursPreviousWeek)"
              unit="ч к прошлой неделе"
            />
          </template>
        </Stat>
      </Stats>
    </section>

    <section>
      <div class="admin-overview__heading">
        <h2>Звонки</h2>
        <Button v-if="canRooms" size="sm" variant="plain" @click="emit('openTab', 'calls')">Вся история</Button>
      </div>
      <Stats label="Звонки">
        <Stat label="Сегодня">
          {{ count(overview.today.calls === undefined ? undefined : overview.today.calls + overview.live.voiceRooms) }}
          <template #note>
            <template v-if="overview.today.calls !== undefined && overview.today.callsYesterday !== undefined">
              <OverviewDelta :current="overview.today.calls" :previous="overview.today.callsYesterday" unit="к вчера" />
              ·
            </template>
            {{ formatCount(overview.live.voiceRooms) }} идут
          </template>
        </Stat>
        <Stat label="Вчера">{{ count(overview.today.callsYesterday) }}</Stat>
        <Stat label="За 7 дней">{{ count(overview.today.callsLast7Days) }}</Stat>
      </Stats>
    </section>

    <section>
      <div class="admin-overview__heading"><h2>Люди</h2></div>
      <Stats label="Люди">
        <Stat label="Активны сегодня" dot="accent">
          {{ formatCount(overview.today.activeAccounts) }}
          <template v-if="yesterday" #note>
            <OverviewDelta
              :current="overview.today.activeAccounts"
              :previous="yesterday.activeAccounts"
              unit="к вчера"
            />
          </template>
        </Stat>
        <Stat label="Новых сегодня" dot="info">
          {{ formatCount(overview.today.newAccounts) }}
          <template v-if="yesterday || week.length === 7" #note>
            <OverviewDelta
              v-if="yesterday"
              :current="overview.today.newAccounts"
              :previous="yesterday.newAccounts"
              unit="к вчера"
            />
            <template v-if="week.length === 7"
              >{{ yesterday ? ' · ' : '' }}{{ formatCount(newThisWeek) }} за неделю</template
            >
          </template>
        </Stat>
      </Stats>
    </section>

    <Section id="server" page="overview" title="Сервер">
      <template #summary>
        <Pill :tone="overview.livekit ? 'success' : 'danger'" dot>
          LiveKit {{ overview.livekit ? 'работает' : 'выключен' }}
        </Pill>
      </template>
      <template #link><Button size="sm" variant="plain" @click="emit('openTab', 'system')">Подробнее</Button></template>
      <OverviewServer :overview="overview" :errors="errors" :now="now" />
    </Section>
  </template>
</template>
