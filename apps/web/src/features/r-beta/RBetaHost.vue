<script setup lang="ts">
// Watches what decides the invitation (calls, own screen share, rings, rooms,
// the account, a `?r-test` link) and draws the window and the form.
import { state } from '@voiceroom/call/engine/core/room-runtime.store';
import { OFFICIAL_ACCOUNT_ID } from '@voiceroom/shared/official-account';
import { onBeforeUnmount, onMounted, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useSessionStore } from '@/features/auth/session.store';
import { useFriendCallStore } from '@/features/friend-call/friend-call.store';
import { useRoomNavigationStore } from '@/features/home/model/room-navigation.store';
import { dmPath } from '@/shared/app-home';
import { useCallActivityStore } from '@/shared/call-activity.store';
import RBetaForm from './RBetaForm.vue';
import RBetaInvitation from './RBetaInvitation.vue';
import { useRBetaStore } from './r-beta.store';

const store = useRBetaStore();
const session = useSessionStore();
const callActivity = useCallActivityStore();
const friendCalls = useFriendCallStore();
const navigation = useRoomNavigationStore();
const route = useRoute();
const router = useRouter();

const sharing = () => state.localScreenStream !== null;

// `sync`: a leave reports the call over and navigates away in the same task.
watch(
  () => callActivity.active,
  (active) => {
    if (active) store.callStarted(sharing());
    else store.callEnded();
  },
  { flush: 'sync' }
);
watch(sharing, (on) => store.sharingChanged(on), { flush: 'sync' });

// The lobby follows the address to the chat, whether or not it is on screen yet.
async function followLink(): Promise<void> {
  if (await store.followLink()) await router.replace(dmPath(OFFICIAL_ACCOUNT_ID));
}

// `?r-test` is taken off the address at once, so that a reload does not ask again;
// the wish itself is remembered over signing in.
watch(
  () => 'r-test' in route.query,
  async (asked) => {
    if (!asked) return;
    store.askByLink();
    const query = { ...route.query };
    delete query['r-test'];
    await router.replace({ path: route.path, query, hash: route.hash });
    await followLink();
  },
  { immediate: true }
);

// Another account, or none, must not meet the previous one's window; an account
// that has just loaded may have one waiting.
watch(
  () => session.user?.id,
  (id, before) => {
    if (before) store.interrupt();
    if (!id) return;
    store.resume();
    void followLink();
  }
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
  if (callActivity.active) store.callStarted(sharing());
  store.resume();
  void followLink();
});
onBeforeUnmount(() => store.interrupt());
</script>

<template>
  <RBetaInvitation v-if="store.view === 'invitation'" />
  <RBetaForm v-else-if="store.view === 'form'" />
</template>
