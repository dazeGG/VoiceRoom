<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { Spinner } from '@voiceroom/ui-kit/components';
import { fetchOpenReports, fetchOpenUserReports } from './api/admin.ts';
import { fetchSupportUnread } from './api/support.ts';
import { provideFrame } from './frame.ts';
import type { HistoryRoom } from './pages/rooms/history-room.ts';
import AccountsPage from './pages/AccountsPage.vue';
import CallPage from './pages/CallPage.vue';
import CallsPage from './pages/CallsPage.vue';
import FeedbackPage from './pages/FeedbackPage.vue';
import OverviewPage from './pages/OverviewPage.vue';
import PeoplePage from './pages/PeoplePage.vue';
import AcquisitionDesktopPage from './pages/acquisition/AcquisitionDesktopPage.vue';
import AcquisitionFunnelPage from './pages/acquisition/AcquisitionFunnelPage.vue';
import AcquisitionRoomCreationPage from './pages/acquisition/AcquisitionRoomCreationPage.vue';
import AcquisitionSitePage from './pages/acquisition/AcquisitionSitePage.vue';
import AudienceActivityPage from './pages/audience/AudienceActivityPage.vue';
import AudienceRetentionPage from './pages/audience/AudienceRetentionPage.vue';
import QualityConnectionPage from './pages/quality/QualityConnectionPage.vue';
import ReportsPage from './pages/ReportsPage.vue';
import RoomsPage from './pages/RoomsPage.vue';
import StaffPage from './pages/StaffPage.vue';
import SupportPage from './pages/SupportPage.vue';
import SystemPage from './pages/SystemPage.vue';
import WidgetsPage from './pages/WidgetsPage.vue';
import PageHeader from './shell/PageHeader.vue';
import Sidebar from './shell/Sidebar.vue';
import { useCan, useStaffStore } from './staff.store.ts';
import {
  TAB_LABELS,
  TAB_TITLES,
  TAB_VIEWS,
  allowedTabs,
  pathOf,
  viewsOf,
  type AdminLocation,
  type AdminTab,
  type CallRef
} from './tabs.ts';
import { useAdminLocation } from './use-admin-location.ts';
import Notice from './Notice.vue';

const session = useStaffStore();
const { location, go } = useAdminLocation();
const { pageTitle, refresh, period } = provideFrame();
const openReports = ref(0);
const canReview = useCan('reports.review');
const supportUnread = ref(0);
const canSupport = useCan('support.reply');
const lastHistoryRoom = shallowRef<HistoryRoom | null>(null);
const roomFocus = computed(() => {
  const id = location.value.historyRoomId;
  if (!id) return null;
  return lastHistoryRoom.value?.id === id ? lastHistoryRoom.value : { id, name: null };
});
const main = useTemplateRef<HTMLElement>('main');

const tabs = computed(() => (session.staff ? allowedTabs(session.staff.permissions) : []));
const tab = computed(() => (tabs.value.includes(location.value.tab) ? location.value.tab : tabs.value[0]));
const onCard = computed(() => tab.value === 'accounts' && location.value.accountId !== null);
const call = computed(() => (tab.value === 'calls' ? location.value.call : undefined));
const views = computed(() => {
  const current = tab.value;
  return current && session.staff ? viewsOf(current, session.staff.permissions) : [];
});
const view = computed(() => {
  const list = views.value;
  return list.find(({ id }) => id === location.value.view)?.id ?? list[0]?.id ?? null;
});
const viewTabs = computed(() =>
  views.value.map(({ id, label }) => ({
    value: id,
    label,
    href: pathOf({ tab: tab.value ?? 'overview', view: id, accountId: null })
  }))
);
const crumb = computed(() => (onCard.value ? TAB_LABELS.accounts : call.value ? TAB_LABELS.calls : null));
const title = computed(() => {
  if (onCard.value) return pageTitle.value ?? 'Аккаунт';
  if (call.value) return 'Звонок';
  return tab.value ? TAB_TITLES[tab.value] : '';
});

function selectTab(next: AdminTab, nextView?: string): void {
  go({ tab: next, view: nextView, accountId: null });
}
function selectView(next: string): void {
  if (tab.value) go({ tab: tab.value, view: next, accountId: null });
}
function showReports(): void {
  selectTab('reports');
}
function openAccount(accountId: string | null): void {
  go({ tab: 'accounts', accountId });
}
function openCall(next: CallRef): void {
  go({ tab: 'calls', accountId: null, call: next });
}
function showCalls(): void {
  selectTab('calls');
}
function openRoomHistory(room: HistoryRoom): void {
  lastHistoryRoom.value = room;
  go({ tab: 'calls', accountId: null, historyRoomId: room.id });
}
function clearRoomHistory(): void {
  go({ tab: 'calls', accountId: null }, true);
}
function setOpenReports(count: number): void {
  openReports.value = count;
}
function setSupportUnread(count: number): void {
  supportUnread.value = count;
}
function reload(): void {
  window.location.reload();
}

onMounted(() => void session.load());
function signOut(): void {
  void session.leave().catch(() => {
    // Leaving still returns to the main site if the sign-out request failed.
  });
}

watch(canReview, (allowed, _, onCleanup) => {
  if (!allowed) return;
  let active = true;
  const load = () =>
    void Promise.all([fetchOpenReports(), fetchOpenUserReports()]).then(
      ([messages, users]) => {
        if (active) setOpenReports(messages.length + users.length);
      },
      () => {}
    );
  load();
  const timer = window.setInterval(load, 60_000);
  onCleanup(() => {
    active = false;
    window.clearInterval(timer);
  });
});

watch(canSupport, (allowed, _, onCleanup) => {
  if (!allowed) return;
  let active = true;
  const load = () =>
    void fetchSupportUnread().then(
      (count) => {
        if (active) setSupportUnread(count);
      },
      () => {}
    );
  load();
  const timer = window.setInterval(load, 60_000);
  onCleanup(() => {
    active = false;
    window.clearInterval(timer);
  });
});

// Where the address says a section or page this role may not open (or an old one), the first it may open takes its place.
const redirect = computed<AdminLocation | null>(() => {
  const current = tab.value;
  if (!current) return null;
  if (current !== location.value.tab) return { tab: current, accountId: null };
  const first = views.value[0]?.id;
  if (!first) return null;
  const requested = location.value.view;
  if (requested !== undefined && views.value.some(({ id }) => id === requested)) return null;
  if (requested === undefined && first === TAB_VIEWS[current]?.[0]?.id) return null;
  return { tab: current, view: first, accountId: null };
});
watch(redirect, (next) => next && go(next, true), { immediate: true });
watch([tab, view, () => location.value.accountId, call], () => main.value?.scrollTo?.({ top: 0 }), { flush: 'post' });
</script>

<template>
  <main v-if="session.failure" class="admin-startup admin-startup--failed">
    <Notice :failure="{ kind: 'failed', message: session.failure }" @retry="reload" />
  </main>
  <div v-else-if="session.staff && tab" class="admin-frame">
    <Sidebar
      :staff="session.staff"
      :tabs="tabs"
      :current="tab"
      :open-reports="openReports"
      :support-unread="supportUnread"
      @select="selectTab"
      @sign-out="signOut"
      @open-account="openAccount"
      @open-room="openRoomHistory"
    />
    <div class="admin-frame__column">
      <PageHeader
        :title="title"
        :crumb="crumb"
        :refresh="refresh"
        :period="period"
        :still="call?.kind === 'finished' ? 'Звонок завершён · данные не меняются' : null"
        :tabs="viewTabs"
        :tabs-label="title"
        :current-tab="view ?? undefined"
        @select-tab="selectView"
      />
      <main ref="main" class="admin-frame__main">
        <div v-if="tab === 'accounts'" class="admin-frame__content">
          <AccountsPage
            :account-id="location.accountId"
            @open-account="openAccount"
            @open-call="openCall"
            @show-calls="showCalls"
          />
        </div>
        <div v-else-if="tab === 'staff'" class="admin-frame__content">
          <StaffPage />
        </div>
        <div v-else-if="tab === 'calls'" class="admin-frame__content">
          <CallPage
            v-if="call"
            :key="call.kind === 'live' ? `live:${call.roomId}` : `finished:${call.callId}`"
            :call="call"
            @back="showCalls"
            @open-account="openAccount"
            @open-room-history="openRoomHistory"
          />
          <CallsPage
            v-else
            :focus-room="roomFocus"
            @open-account="openAccount"
            @open-call="openCall"
            @clear-room-history="clearRoomHistory"
          />
        </div>
        <div v-else-if="tab === 'support'" class="admin-frame__content admin-frame__content--fill">
          <SupportPage @unread="setSupportUnread" @open-account="openAccount" />
        </div>
        <div v-else class="admin-frame__content">
          <OverviewPage
            v-if="tab === 'overview'"
            @open-reports="showReports"
            @open-tab="selectTab"
            @open-account="openAccount"
            @open-call="openCall"
          />
          <RoomsPage v-else-if="tab === 'rooms'" @open-room-history="openRoomHistory" />
          <template v-else-if="tab === 'acquisition'">
            <AcquisitionDesktopPage v-if="view === 'desktop'" />
            <AcquisitionFunnelPage v-else-if="view === 'funnel'" />
            <AcquisitionRoomCreationPage v-else-if="view === 'room-creation'" />
            <AcquisitionSitePage v-else />
          </template>
          <template v-else-if="tab === 'audience'">
            <PeoplePage v-if="view === 'people'" @open-account="openAccount" />
            <AudienceRetentionPage v-else-if="view === 'retention'" />
            <AudienceActivityPage v-else />
          </template>
          <template v-else-if="tab === 'quality'">
            <FeedbackPage v-if="view === 'feedback'" />
            <QualityConnectionPage v-else @open-calls="showCalls" />
          </template>
          <SystemPage v-else-if="tab === 'system'" />
          <WidgetsPage v-else-if="tab === 'widgets'" @open-account="openAccount" @open-call="openCall" />
          <ReportsPage v-else-if="tab === 'reports'" @resolved="setOpenReports" @open-account="openAccount" />
        </div>
      </main>
    </div>
  </div>
  <main v-else class="admin-startup">
    <div class="admin-startup__status" role="status"><Spinner />Загрузка…</div>
  </main>
</template>
