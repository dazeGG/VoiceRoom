<script setup lang="ts">
import { RoomStage } from '@voiceroom/call/views';
import { computed, shallowRef, watch, watchEffect } from 'vue';
import { useSessionStore } from '@/features/auth/session.store';
import { state as roomClientState } from '@voiceroom/call/engine/core/room-runtime.store';
import { useCallPageStore } from '@voiceroom/call/engine/core/call-page.store';
import { useScreenSourceUiStore } from '@voiceroom/call/engine/core/screen-source-ui.store';
import { syncRemoteCameraDemand } from '@voiceroom/call/engine/services/livekit/remote-participants';
import { usePortraitCallLayout } from '../mobile-call-layout';
import { useMobileCallUiStore } from '../mobile-call-ui.store';
import MidnightScene from '../new-year/MidnightScene.vue';
import MidnightSky from '../new-year/MidnightSky.vue';
import { useMidnightStore } from '../new-year/midnight.store';
import { useParticipantContextUiStore } from '../participant-context-ui.store';
import { useDockAutoHide } from '../use-dock-auto-hide';
import { useParticipantsUiStore } from '@voiceroom/call/engine/core/participants-ui.store';
import RoomChat from './RoomChat.vue';
import RoomCtaSlot from './RoomCtaSlot.vue';
import RoomDock from './RoomDock.vue';
import ScreenStage from './ScreenStage.vue';
import StageTiles from './StageTiles.vue';

const props = defineProps<{ onOpenSettings?: (() => void) | undefined; settingsOpen?: boolean }>();
const session = useSessionStore();
const page = useCallPageStore();
const participantsUi = useParticipantsUiStore();
const mobileCallUi = useMobileCallUiStore();
const mobileCallActive = computed(() => mobileCallUi.isMobileCallActive());
const portrait = usePortraitCallLayout();
const screenSource = useScreenSourceUiStore();
const midnight = useMidnightStore();
const screenStage = shallowRef<HTMLElement | null>(null);
const participantMenu = useParticipantContextUiStore();
// The greeting takes the tiles away with their menu: left open, or opened from the chat meanwhile,
// it would come back with them and take the focus.
watch(
  () => midnight.sceneActive,
  () => participantMenu.closeParticipantContextMenu('', false)
);
const canAutoHideDock = useDockAutoHide(() => !session.user);
const dockAutoHides = computed(
  () =>
    page.screen === 'room' &&
    canAutoHideDock.value &&
    !portrait.value &&
    roomClientState.joined &&
    !props.settingsOpen &&
    !screenSource.open &&
    !roomClientState.screenStarting
);

// Each camera layer follows the size of its tile: re-pick them whenever the
// spotlight, the screen stage or the number of people changes.
const layoutKey = computed(() =>
  [
    participantsUi.focusedParticipantId,
    // A phone draws the call itself (MobileCallStage) until someone's screen is opened.
    mobileCallActive.value,
    mobileCallUi.getMobileSpotlightPeerId(),
    roomClientState.viewedScreenPeerId,
    roomClientState.peers.size
  ].join('|')
);

// Like the Svelte $effect, this also follows what syncRemoteCameraDemand reads itself:
// a peer's LiveKit participant or camera changing without the head count changing.
watchEffect(() => {
  if (layoutKey.value !== '') void syncRemoteCameraDemand();
});
</script>

<template>
  <RoomStage :hidden="page.screen !== 'room'" :class="{ 'room-layout--dock-autohide': dockAutoHides }">
    <template #screen><ScreenStage @stage-change="screenStage = $event" /></template>
    <template v-if="!mobileCallActive" #tiles>
      <MidnightScene v-if="midnight.sceneActive" />
      <StageTiles v-else />
    </template>
    <template #dock>
      <MidnightSky v-if="!mobileCallActive" :screen-stage="screenStage" />
      <div v-if="!mobileCallActive" class="stage__dock"><RoomDock :on-open-settings="onOpenSettings" /></div>
      <Teleport to="body" :disabled="!mobileCallActive"><RoomCtaSlot /></Teleport>
    </template>
    <template #panel><RoomChat :show-participants="roomClientState.roomIsStatic" /></template>
  </RoomStage>
</template>
