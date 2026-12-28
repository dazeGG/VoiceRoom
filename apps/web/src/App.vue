<script setup lang="ts">
// What apps/web's routes/+layout.svelte did around every page: the device
// boundary, the deploy check and its update notice, the call feedback question,
// and the app-wide listeners (theme, desktop system, emoji copy).
import { t } from '@/shared/i18n';
import { computed, onBeforeUnmount, onMounted, provide, ref, watch, watchEffect } from 'vue';
import { RouterView, useRoute, useRouter } from 'vue-router';
import { Toast } from '@voiceroom/ui-kit/components';
import { useToastUiStore } from '@voiceroom/call/engine/core/toast-ui.store';
import { clientRoomName, useVoiceSessionStore } from '@voiceroom/call/engine';
import { loadAccountBadges } from '@/api/badges';
import { onContractViolation } from '@/api/contract-violations';
import { useAppUpdateStore } from '@/features/app-update/app-update.store';
import AppUpdateNotice from '@/features/app-update/AppUpdateNotice.vue';
import { reloadNavigationsOnUpdate } from '@/features/app-update/update-navigation';
import { createVersionCheck } from '@/features/app-update/version-check';
import { useCallFeedbackStore } from '@/features/call-feedback/call-feedback.store';
import CallFeedbackPrompt from '@/features/call-feedback/CallFeedbackPrompt.vue';
import FriendCallHost from '@/features/friend-call/FriendCallHost.vue';
import { useToastsStore } from '@/features/home/model/toasts.store';
import RBetaHost from '@/features/r-beta/RBetaHost.vue';
import { useLeaveScreenStore } from '@/features/room/leave-screen.store';
import { applyDesktopBoundaryToDocument } from '@/platform/desktop-boundary';
import { syncDesktopCallState } from '@/platform/desktop-call';
import { bindDesktopSystem } from '@/platform/desktop-system';
import { isMobileRoute } from '@/platform/mobile-routes';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import { useMyHatsSync } from '@/entities/hats/use-my-hats-sync';
import PageLoadFailed from '@/shared/components/PageLoadFailed.vue';
import { useCallActivityStore } from '@/shared/call-activity.store';
import { installEmojiCopy } from '@/shared/chat/emoji-copy';
import { THEME_UPDATE_KEY } from '@/shared/theme/theme-update';
import EmojiText from '@/shared/chat/EmojiText.vue';
import { useThemeStore } from '@/shared/theme/theme.store';
import { LEGACY_APP_HOME } from '@/shared/app-home';

defineProps<{ initialRouteFailed?: boolean }>();

const route = useRoute();
const router = useRouter();
const appUpdate = useAppUpdateStore();
const callActivity = useCallActivityStore();
// For a theme card with a code from a newer version; never during a call, which a reload would drop.
provide(THEME_UPDATE_KEY, {
  available: () => appUpdate.pending !== 'none' && !callActivity.active,
  apply: () => void appUpdate.apply()
});
const callFeedback = useCallFeedbackStore();
const leaveScreen = useLeaveScreenStore();
const theme = useThemeStore();
const appearance = useAppearanceStore();
useMyHatsSync();
const toasts = useToastsStore();
const roomToasts = useToastUiStore();
const voiceSession = useVoiceSessionStore();
roomToasts.useViewportTimers();

const toastItems = computed(() => [...toasts.items, ...roomToasts.items]);

function dismissToast(id: string): void {
  if (toasts.items.some((toast) => toast.id === id)) toasts.dismissToast(id);
  else roomToasts.dismissToastUi(id);
}

const boundaryReady = ref(false);
const desktopAllowed = ref(false);
const roomClientAllowed = ref(false);
// Phones get only the routes in mobile-routes.ts; the rest keep the block
// screen below.
const allowed = computed(() => desktopAllowed.value || (roomClientAllowed.value && isMobileRoute(route.meta.routeId)));
const showFriendCalls = computed(
  () => desktopAllowed.value || route.meta.routeId === LEGACY_APP_HOME || route.meta.routeId === '/r/[roomId]'
);

// The build marker belongs to web. The desktop shell reports its own updates through the bridge.
const versionCheck = createVersionCheck({
  version: import.meta.env.VITE_APP_VERSION,
  interval: 5 * 60_000,
  enabled: !import.meta.env.DEV,
  onUpdated: () => appUpdate.configure({ webUpdated: true })
});

// Once a new web app is out, the next move inside the app loads it as a
// full page, so it arrives without a separate reload; never during a call.
const removeUpdateGuard = reloadNavigationsOnUpdate(router, {
  updated: () => appUpdate.webUpdated,
  inCall: () => callActivity.active
});

function checkForUpdate(): void {
  void versionCheck.check();
}

const cleanups: Array<() => void> = [];

// The account marks load once a page may show; behind the block screen
// nothing talks to the API.
const stopBadges = watch(
  () => boundaryReady.value && allowed.value,
  (ready) => {
    if (!ready) return;
    void loadAccountBadges();
    stopBadges();
  },
  { flush: 'sync' }
);

watchEffect(() => {
  const roomId = voiceSession.roomId || '';
  syncDesktopCallState({
    active: Boolean(roomId),
    micMuted: voiceSession.muted,
    outputMuted: voiceSession.deafened,
    roomId,
    roomName: roomId ? clientRoomName(roomId) || roomId : ''
  });
});

watchEffect(() => {
  const icon = document.getElementById('app-favicon');
  if (icon instanceof HTMLLinkElement) {
    icon.href = appearance.festiveDecor ? '/voiceroom-icon-festive.svg' : '/voiceroom-icon.svg';
  }
});

onMounted(() => {
  let safeModeToast: string | undefined;
  cleanups.push(
    theme.initTheme((enabled) => {
      if (safeModeToast) toasts.dismissToast(safeModeToast);
      safeModeToast = enabled
        ? toasts.pushToast(t('Своя тема и CSS отключены до следующего запуска'), {
            actions: [{ label: t('Включить'), onClick: theme.leaveSafeMode }]
          })
        : undefined;
    })
  );
  appearance.initAppearance();
  cleanups.push(appearance.observeNewYearEvent());
  // "How was the call?" asked by a leave on the page before this load.
  callFeedback.restorePendingCallFeedback();
  const policy = applyDesktopBoundaryToDocument();
  desktopAllowed.value = policy.desktopAllowed;
  roomClientAllowed.value = policy.roomClientAllowed;
  boundaryReady.value = true;
  // Game mode and wake-ups from the desktop app; nothing in a browser.
  // The realtime module loads lazily: pages without a socket never need it.
  cleanups.push(
    bindDesktopSystem({
      onWake: (reason) => {
        void import('@/api/realtime').then((realtime) => realtime.getAppRealtime().probeLiveness());
        if (callActivity.active) {
          // Optional diagnostics must not interfere with the existing wake recovery.
          void import('@voiceroom/call/engine/room/capture-diagnostics')
            .then((diagnostics) => diagnostics.noteWakeUnlock(reason))
            .catch(() => undefined);
        }
      }
    })
  );
  // Emoji drawn as artwork copy as their characters anywhere in the app.
  cleanups.push(installEmojiCopy());
  cleanups.push(appUpdate.bind());
  // Check the web build after visibility changes, realtime reconnects and
  // contract mismatches. Each can occur without a web deploy.
  const onVisibility = () => {
    if (document.visibilityState === 'visible') checkForUpdate();
  };
  document.addEventListener('visibilitychange', onVisibility);
  cleanups.push(() => document.removeEventListener('visibilitychange', onVisibility));
  cleanups.push(onContractViolation(checkForUpdate));
  let stopRestore: (() => void) | null = null;
  let unmounted = false;
  void import('@/api/realtime').then((realtime) => {
    if (!unmounted) stopRestore = realtime.getAppRealtime().onRestore(checkForUpdate);
  });
  cleanups.push(() => {
    unmounted = true;
    stopRestore?.();
  });
});

onBeforeUnmount(() => {
  stopBadges();
  removeUpdateGuard();
  versionCheck.stop();
  syncDesktopCallState({ active: false, micMuted: false, outputMuted: false, roomId: '', roomName: '' });
  for (const cleanup of cleanups.splice(0)) cleanup();
});
</script>

<template>
  <PageLoadFailed v-if="initialRouteFailed" />
  <main v-else-if="!boundaryReady" class="device-boundary" :aria-label="t('Проверка устройства')" aria-busy="true">
    <section class="device-boundary__card">
      <p class="device-boundary__text">{{ t('Проверяем устройство') }}</p>
      <h1 class="device-boundary__title">{{ t('VoiceRoom запускается') }}</h1>
    </section>
  </main>
  <template v-else-if="allowed">
    <RouterView />
    <FriendCallHost v-if="showFriendCalls" :mobile="!desktopAllowed" />
    <Toast id="toast" viewport-class="app-toast-viewport" :toasts="toastItems" :on-dismiss="dismissToast">
      <template #message="{ message }"><EmojiText :text="message" /></template>
    </Toast>
    <AppUpdateNotice :in-call="callActivity.active" />
    <!-- The leave screen asks the question itself, as the bottom of its own window. -->
    <CallFeedbackPrompt :hidden="callActivity.active || leaveScreen.open" />
    <!-- After the question above, never together with it. -->
    <RBetaHost />
  </template>
  <main v-else class="device-boundary" :aria-label="t('Неподдерживаемое устройство')" aria-live="polite">
    <section class="device-boundary__card">
      <p class="device-boundary__text">{{ t('Только для компьютера') }}</p>
      <h1 class="device-boundary__title">{{ t('Откройте VoiceRoom на компьютере') }}</h1>
      <p class="device-boundary__text">
        {{ t('Мобильный клиент не запускает сессию, realtime, голос, медиа или push-уведомления.') }}
      </p>
    </section>
  </main>
</template>
