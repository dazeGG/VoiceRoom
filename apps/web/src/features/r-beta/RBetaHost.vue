<script setup lang="ts">
// Watches what decides the invitation (calls, own screen share, rings, rooms),
// measures the app during calls and draws the windows.
import { state } from '@voiceroom/call/engine/core/room-runtime.store';
import { onBeforeUnmount, onMounted, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useFriendCallStore } from '@/features/friend-call/friend-call.store';
import { useRoomNavigationStore } from '@/features/home/model/room-navigation.store';
import { readDesktopRuntime } from '@/platform/desktop-system';
import { useCallActivityStore } from '@/shared/call-activity.store';
import { isWindows } from './r-beta';
import { createLoadSampler } from './r-beta-load';
import RBetaCollecting from './RBetaCollecting.vue';
import RBetaCompare from './RBetaCompare.vue';
import RBetaHow from './RBetaHow.vue';
import RBetaInvitation from './RBetaInvitation.vue';
import { useRBetaStore } from './r-beta.store';

const store = useRBetaStore();
const callActivity = useCallActivityStore();
const friendCalls = useFriendCallStore();
const navigation = useRoomNavigationStore();
const route = useRoute();

const bridge = window.voiceRoomDesktopLoad;
const sampler =
  readDesktopRuntime()?.isDesktop && isWindows(navigator.userAgent) && typeof bridge?.read === 'function'
    ? createLoadSampler(() => bridge.read())
    : null;

const sharing = () => state.localScreenStream !== null;

function measure(): void {
  if (callActivity.active) sampler?.start(sharing() ? 'stream' : 'voice');
  else sampler?.stop();
}

// `sync`: a leave reports the call over and navigates away in the same task.
watch(
  () => callActivity.active,
  (active) => {
    if (active) store.callStarted(sharing());
    else store.callEnded();
    measure();
  },
  { flush: 'sync' }
);
watch(
  sharing,
  (on) => {
    store.sharingChanged(on);
    measure();
  },
  { flush: 'sync' }
);

watch(
  () => friendCalls.incoming.length,
  (count, before) => {
    if (count > before) store.interrupt();
  }
);
// A room opened meanwhile: a preview in the lobby, or a room page.
watch(
  () => [navigation.viewedRoomId, navigation.embeddedRoomId],
  (rooms, before) => {
    if (rooms.some((room, index) => room && room !== before[index])) store.interrupt();
  }
);
watch(
  () => route.path,
  () => {
    if (route.meta.routeId === '/r/[roomId]') store.interrupt();
  }
);

onMounted(() => {
  if (callActivity.active) {
    store.callStarted(sharing());
    measure();
  }
  store.resume();
});
onBeforeUnmount(() => {
  sampler?.stop();
  store.interrupt();
});
</script>

<template>
  <RBetaInvitation
    v-if="store.view === 'invitation' && store.call"
    :kind="store.call.kind"
    :duration-ms="store.call.durationMs"
    :share-ms="store.call.shareMs"
  />
  <RBetaCompare v-else-if="store.view === 'compare'" />
  <RBetaCollecting v-else-if="store.view === 'collecting'" />
  <RBetaHow v-else-if="store.view === 'how'" />
</template>
