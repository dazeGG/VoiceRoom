<script setup lang="ts">
import { Button, Callout, MascotIcon } from '@voiceroom/ui-kit/components';
// What /r/:roomId shows on a load or a real navigation: the lobby for a
// signed-in desktop visit, the room itself for a guest or a phone.
import { t } from '@/shared/i18n';
import { computed, onMounted, ref, watch } from 'vue';
import { useSessionStore } from '@/features/auth/session.store';
import { signOut } from '@/features/home/model/sign-out';
import { useToastsStore, type ToastOptions } from '@/features/home/model/toasts.store';
import { loadRoomPage } from '@/features/room/prefetch';
import { lazyPage } from '@/shared/components/lazy-page';
import { ProfileCardHost } from '@/features/home/components/profile-card';
import OpenInAppScreen from '@/features/home/components/OpenInAppScreen.vue';
import { applyDesktopBoundaryToDocument } from '@/platform/desktop-boundary';
import {
  buildAppRoomLink,
  consumeInAppRoomNavigation,
  initialRoomEntryReason,
  launchAppLink,
  readOpenInAppSignals,
  shouldOfferOpenInApp
} from '@/platform/open-in-app';
import { usePageHead } from './use-page-head';

const props = defineProps<{ roomId: string }>();

// Both pages are chunks of their own, so the landing does not ship them. The
// room page, which the lobby embeds too, loads beside the session check; the
// lobby only once the session says this visit is signed in.
const LobbyPage = lazyPage(() => import('@/features/home/LobbyPage.vue'));
const RoomPage = lazyPage(loadRoomPage);
const GuestCallSettings = lazyPage(() => import('@/features/home/components/settings/GuestCallSettings.vue'));

usePageHead('VoiceRoom');

const session = useSessionStore();
const toasts = useToastsStore();

const boundaryReady = ref(false);
const desktopAllowed = ref(false);
// A phone may open this page: the room itself works in a mobile browser, but a
// signed-in phone gets the standalone room, never the desktop lobby.
const roomAllowed = ref(false);
const loggingOut = ref(false);
const guestBrowserEntry = ref<'implicit' | 'explicit' | null>(null);
let guestAppLaunched = false;
const inAppNavigation = ref(false);
const explicitRoomEntry = ref(false);
// Guests auto-join as soon as RoomPage mounts, so the offer is decided before
// it renders. Signed-in users get the same offer from LobbyPage.
const guestOpenInApp = computed(
  () =>
    boundaryReady.value &&
    session.loaded &&
    !session.user &&
    !session.loadError &&
    Boolean(props.roomId) &&
    guestBrowserEntry.value === null &&
    !inAppNavigation.value &&
    shouldOfferOpenInApp(readOpenInAppSignals())
);

watch(guestOpenInApp, (offer) => {
  if (!offer || guestAppLaunched) return;
  guestAppLaunched = true;
  openGuestRoomInApp();
});

function openGuestRoomInApp(): void {
  const link = buildAppRoomLink(props.roomId, window.location.hostname);
  if (link) launchAppLink(link);
  else guestBrowserEntry.value = 'implicit';
}

onMounted(() => {
  // Read before boundaryReady so the offer below never sees a stale mark.
  inAppNavigation.value = consumeInAppRoomNavigation();
  explicitRoomEntry.value = initialRoomEntryReason() === 'join';
  const policy = applyDesktopBoundaryToDocument();
  desktopAllowed.value = policy.desktopAllowed;
  roomAllowed.value = policy.roomClientAllowed;
  boundaryReady.value = true;
  if (!policy.roomClientAllowed) return;
  loadRoomPage().catch(() => {});

  void session.loadSession().catch(() => {});
});

function showToast(message: string, options?: ToastOptions): void {
  toasts.pushToast(message, options);
}

function retrySessionLoad(): void {
  if (!session.loaded) return;
  session.loaded = false;
  void session.loadSession(true).catch(() => {});
}

async function handleLogout(): Promise<void> {
  if (loggingOut.value) return;
  loggingOut.value = true;
  try {
    await signOut();
    showToast(t('Вы вышли из аккаунта'));
  } catch (error) {
    showToast(error instanceof Error && error.message ? error.message : t('Не удалось выйти'));
  } finally {
    loggingOut.value = false;
  }
}
</script>

<template>
  <div v-if="!boundaryReady" class="app-shell">
    <main class="auth-loader" :aria-label="t('Проверка устройства')" aria-busy="true">
      <div class="auth-loader__card">
        <span class="auth-loader__orb"><MascotIcon variant="look" :size="52" /></span>
        <p class="auth-loader__kicker">{{ t('Проверяем устройство') }}</p>
        <h1 class="auth-loader__title">{{ t('VoiceRoom запускается') }}</h1>
      </div>
    </main>
  </div>
  <div v-else-if="!roomAllowed" class="app-shell">
    <main class="auth-session-error" :aria-label="t('Неподдерживаемое устройство')" aria-live="polite">
      <div class="auth-session-error__card">
        <p class="auth-session-error__context">{{ t('Только для компьютера') }}</p>
        <Callout
          title-as="h1"
          tone="warning"
          :title="t('Откройте комнату на компьютере')"
          :text="t('Мобильные браузеры не подключаются к realtime, LiveKit, медиа и push-инфраструктуре VoiceRoom.')"
        />
      </div>
    </main>
  </div>
  <div v-else-if="!session.loaded" class="app-shell">
    <main class="auth-loader" :aria-label="t('Загрузка аккаунта')" aria-busy="true">
      <div class="auth-loader__card">
        <span class="auth-loader__orb"><MascotIcon variant="look" :size="52" /></span>
        <p class="auth-loader__kicker">{{ t('Проверяем сессию') }}</p>
        <h1 class="auth-loader__title">{{ t('Открываем комнату') }}</h1>
      </div>
    </main>
  </div>
  <div v-else-if="session.loadError" class="app-shell">
    <main class="auth-session-error" :aria-label="t('Ошибка проверки аккаунта')" aria-live="polite">
      <div class="auth-session-error__card">
        <p class="auth-session-error__context">{{ t('Сессия не проверена') }}</p>
        <Callout
          title-as="h1"
          tone="danger"
          :title="t('Не удалось проверить аккаунт')"
          :text="
            t(
              'Проверьте подключение к серверу и повторите попытку. Мы не будем открывать комнату как гостевую, пока проверка не пройдет.'
            )
          "
        >
          <template #actions>
            <Button variant="primary" size="sm" @click="retrySessionLoad">{{ t('Повторить') }}</Button>
          </template>
        </Callout>
      </div>
    </main>
  </div>
  <LobbyPage
    v-else-if="session.user && desktopAllowed"
    :key="session.user.id"
    :user="session.user"
    :logging-out="loggingOut"
    @logout="handleLogout"
    @toast="showToast"
  />
  <OpenInAppScreen
    v-else-if="guestOpenInApp"
    @retry="openGuestRoomInApp"
    @continue="guestBrowserEntry = 'explicit'"
    @dismiss="guestBrowserEntry = 'implicit'"
  />
  <template v-else>
    <RoomPage
      :key="`${roomId}:${session.user?.id ?? ''}`"
      :room-id="roomId"
      :explicit-auto-join="guestBrowserEntry === 'explicit' || explicitRoomEntry"
      auto-join
    >
      <template #callSettings="{ open, close }">
        <GuestCallSettings v-if="open" @close="close" />
      </template>
    </RoomPage>
    <!-- The lobby mounts its own host; a second one would fight it for the card. -->
    <ProfileCardHost @toast="(message: string) => showToast(message)" />
  </template>
</template>
