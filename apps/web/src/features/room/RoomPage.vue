<script setup lang="ts">
import { Garland } from '@voiceroom/ui-kit/components';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { applyDesktopBoundaryToDocument, setRoomRouteActive } from '@/platform/desktop-boundary';
import { useSessionStore } from '@/features/auth/session.store';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import { useCallPageStore } from '@voiceroom/call/engine/core/call-page.store';
import { useGuestTryOnStore } from '@/entities/hats/guest-try-on.store';
import { useGuestHatClaim } from '@/entities/hats/use-guest-hat-claim';
import { useMobileCallUiStore } from './mobile-call-ui.store';
import { useMidnightStore } from './new-year/midnight.store';
import { useRoomShell } from './shell';
import { getMissingRoomLabel } from './adapters/web-peer-session';
import LeaveScreen from './components/LeaveScreen.vue';
import MidnightBanner from './components/MidnightBanner.vue';
import MobileCallStage from './components/MobileCallStage.vue';
import NotFoundScreen from './components/NotFoundScreen.vue';
import RoomElsewhereScreen from './components/RoomElsewhereScreen.vue';
import RoomEntryErrorScreen from './components/RoomEntryErrorScreen.vue';
import RoomModerationScreen from './components/RoomModerationScreen.vue';
import RoomOverlays from './components/RoomOverlays.vue';
import RoomSettingsDialog from './components/RoomSettingsDialog.vue';
import RoomStage from './components/RoomStage.vue';
import RoomTopbar from './components/RoomTopbar.vue';
import StartRoomScreen from './components/StartRoomScreen.vue';

const props = withDefaults(
  defineProps<{
    embeddedRoomId?: string;
    roomId?: string;
    autoJoin?: boolean;
    explicitAutoJoin?: boolean;
    settingsOpen?: boolean;
    /** Takes the place of the call engine: the dev New Year sandbox shows this page over a faked call. */
    mountClient?: ((root: HTMLElement) => () => void) | undefined;
  }>(),
  { embeddedRoomId: '', roomId: '', autoJoin: false, mountClient: undefined }
);
const slots = defineSlots<{ callSettings?: (props: { open: boolean; close: () => void }) => unknown }>();

const roomRoot = ref<HTMLElement>();
const embedded = computed(() => Boolean(props.embeddedRoomId));
const shell = useRoomShell();
const session = useSessionStore();
const appearance = useAppearanceStore();
const callPage = useCallPageStore();
const mobileCall = useMobileCallUiStore();
const guestTryOn = useGuestTryOnStore();
useGuestHatClaim();
const midnight = useMidnightStore();
// In a call only a still garland hangs under the top bar: nothing moves next to the voice.
const showGarland = computed(
  () => appearance.festiveDecor && callPage.screen === 'room' && !mobileCall.isMobileCallActive()
);
const localSettingsAvailable = computed(() => session.loaded && !session.user && Boolean(slots.callSettings));
const localSettingsOpen = ref(false);
const settingsAction = computed(() => (localSettingsAvailable.value ? openSettings : undefined));
const showSettings = computed(() => props.settingsOpen || (localSettingsAvailable.value && localSettingsOpen.value));

function openSettings(): void {
  localSettingsOpen.value = true;
}

function closeSettings(): void {
  localSettingsOpen.value = false;
}

let cleanup: (() => void) | undefined;
let uninstallGuestTryOn: (() => void) | undefined;
let mountedClient = false;
let uninstallMidnight: (() => void) | undefined;

onMounted(() => {
  uninstallGuestTryOn = guestTryOn.install();
  uninstallMidnight = midnight.install(() => !roomRoot.value?.closest('[hidden]'));
  const policy = applyDesktopBoundaryToDocument();
  if (!policy.roomClientAllowed) return;

  mountedClient = true;
  // Before the client loads: on a phone it opens the realtime socket only
  // while this page is marked active.
  setRoomRouteActive(true);

  if (props.mountClient && roomRoot.value) {
    cleanup = props.mountClient(roomRoot.value);
    return;
  }

  void import('@voiceroom/call/engine/main').then(({ mountRoomClient }) => {
    if (!mountedClient || !roomRoot.value) return;
    cleanup = mountRoomClient(roomRoot.value, {
      roomId: props.embeddedRoomId || props.roomId,
      roomRoute: Boolean(props.embeddedRoomId) || window.location.pathname.startsWith('/r/'),
      missingRoomLabel: getMissingRoomLabel(),
      embedded: Boolean(props.embeddedRoomId),
      shell,
      autoJoin: props.autoJoin,
      explicitAutoJoin: props.explicitAutoJoin
    });
  });
});

onBeforeUnmount(() => {
  uninstallGuestTryOn?.();
  uninstallMidnight?.();
  if (!mountedClient) return;
  mountedClient = false;
  cleanup?.();
  setRoomRouteActive(false);
});
</script>

<template>
  <div ref="roomRoot" :class="['app-shell', { 'room-embedded-shell': embedded }]">
    <div class="room-page__header" :class="{ 'room-page__header--festive': showGarland }">
      <RoomTopbar :language-in-settings="embedded" />
      <Garland v-if="showGarland" :seed="embedded ? 11 : 7" />
      <!-- Inside the header so the row it takes comes out of the stage. -->
      <MidnightBanner v-if="!mobileCall.isMobileCallActive()" />
    </div>
    <StartRoomScreen />
    <RoomStage :on-open-settings="settingsAction" :settings-open="showSettings" />
    <MobileCallStage :on-open-settings="settingsAction" :settings-open="showSettings" />
    <RoomEntryErrorScreen />
    <RoomModerationScreen />
    <RoomElsewhereScreen />
    <NotFoundScreen />
    <RoomOverlays />
    <RoomSettingsDialog />
    <slot v-if="localSettingsAvailable" name="callSettings" :open="localSettingsOpen" :close="closeSettings" />
    <LeaveScreen />
  </div>
</template>
