<script setup lang="ts">
// One simulated person's room: the real room page over a faked call. Time comes from the shared
// clock; after a jump the page is mounted anew and lives through the moments before it again.
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useCallPageStore } from '@voiceroom/call/engine/core/call-page.store';
import { state } from '@voiceroom/call/engine/core/room-runtime.store';
import { useScreenUiStore } from '@voiceroom/call/engine/core/screen-ui.store';
import { useGuestTryOnStore } from '@/entities/hats/guest-try-on.store';
import { useSessionStore } from '@/features/auth/session.store';
import NewYearLobbyGreeting from '@/features/home/components/NewYearLobbyGreeting.vue';
import { useLeaveScreenStore } from '@/features/room/leave-screen.store';
import { useMobileCallUiStore } from '@/features/room/mobile-call-ui.store';
import { useMidnightStore } from '@/features/room/new-year/midnight.store';
import { useRoomUiStore } from '@/features/room/room-ui.store';
import RoomPage from '@/features/room/RoomPage.vue';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import { useLocaleStore } from '@/shared/i18n';
import { GOAT_CUE_SECONDS, GOAT_INTRO_SECONDS } from '@/shared/season/goat-assets';
import { newYearMidnight } from '@/shared/season/midnight';
import { seasonNow } from '@/shared/season/clock';
import { OUTSIDE_LINES, describeView } from './describe';
import { createFakeMedia } from './fake-media';
import { frameEnv } from './frame-env';
import { DEVICES, momentsUpTo, viewerOf } from './scenario';
import { momentOf } from './time';
import { createWorld } from './world';

const env = frameEnv();
const viewer = viewerOf(env.scenario);
const media = createFakeMedia();
const world = createWorld(env, media);

const session = useSessionStore();
const midnight = useMidnightStore();
const mobileCall = useMobileCallUiStore();
const roomUi = useRoomUiStore();
const tryOn = useGuestTryOnStore();
const leaveScreen = useLeaveScreenStore();
void useLocaleStore().select('ru');
useAppearanceStore().setDecorAnimations(!env.scenario.reduced);
session.setUser(
  viewer.account
    ? {
        avatarAccent: null,
        avatarColorKey: 'blue',
        avatarUrl: null,
        createdAt: 1,
        displayName: viewer.name,
        dnd: false,
        doNotDisturb: false,
        id: viewer.key,
        login: viewer.key,
        presenceStatus: 'online',
        hasUsedDesktopApp: false,
        appPromptSeen: true
      }
    : null
);

const alive = ref(false);
const lobbyClosed = ref(false);
let seek = 0;
let building = false;
let goatStage = -1;
let ticker: number | undefined;

/** The room chat takes its room from the address, so the page is opened under a room's address. */
async function show(): Promise<void> {
  const address = window.location.pathname + window.location.search;
  window.history.replaceState(window.history.state, '', `/r/newyear-dev${window.location.search}`);
  alive.value = true;
  await nextTick();
  window.history.replaceState(window.history.state, '', address);
}

/** What RoomPage does with the call engine, done with the fake call instead. */
function mountClient(): () => void {
  void replay();
  return () => {
    state.joined = false;
    state.self = null;
    state.peers.clear();
  };
}

async function replay(): Promise<void> {
  const target = momentOf(env.clock());
  const moments = momentsUpTo(env.scenario, target);
  for (const moment of moments) {
    env.replayAt = moment;
    world.apply(moment);
    await nextTick();
    await nextTick();
  }
  env.replayAt = null;
  if (env.scenario.view !== 'room') {
    tryOn.pick('midnight');
    if (env.scenario.view === 'register') tryOn.startRegistration();
    else leaveScreen.openLeaveScreen({ roomId: state.roomId, isStatic: false, guest: true });
  }
  building = false;
}

async function rebuild(): Promise<void> {
  building = true;
  lobbyClosed.value = false;
  seek = env.clock().seek;
  goatStage = -1;
  alive.value = false;
  await nextTick();
  media.stop();
  localStorage.clear();
  leaveScreen.open = false;
  tryOn.discardPending();
  roomUi.closeChat();
  const screen = useScreenUiStore();
  screen.activeStream = null;
  screen.stageVisible = false;
  useCallPageStore().screenView = false;
  if (env.scenario.view === 'lobby') {
    alive.value = true;
    building = false;
    return;
  }
  env.replayAt = momentsUpTo(env.scenario, momentOf(env.clock()))[0] ?? null;
  world.open();
  await show();
}

/** Keeps the goat on the timeline: its videos run at the clock's speed and stand when it stands. */
function followGoat(): void {
  const clock = env.clock();
  const offset = midnight.videoOffset();
  const stage = [0, GOAT_CUE_SECONDS, GOAT_INTRO_SECONDS].filter((edge) => offset >= edge).length;
  // Its own timers run on the real clock: tell it to look again when the moment it waits for passes.
  if (stage !== goatStage) {
    goatStage = stage;
    document.dispatchEvent(new Event('visibilitychange'));
  }
  for (const [index, video] of document.querySelectorAll<HTMLVideoElement>('.fire-goat video').entries()) {
    if (video.classList.contains('fire-goat__layer--idle')) continue;
    video.playbackRate = clock.speed;
    if (clock.playing) {
      if (video.paused && !video.ended) void video.play().catch(() => {});
      continue;
    }
    video.pause();
    const loop = index % 2 === 1;
    const at = loop ? Math.max(0, offset - GOAT_INTRO_SECONDS) % (video.duration || 1) : Math.max(0, offset);
    const wanted = Math.min(at, video.duration || at);
    if (Math.abs(video.currentTime - wanted) > 0.05) video.currentTime = wanted;
  }
}

function tick(): void {
  if (building || env.scenario.view === 'lobby') return;
  const clock = env.clock();
  if (clock.seek !== seek) {
    void rebuild();
    return;
  }
  const t = momentOf(clock);
  world.apply(t);
  if (clock.playing) {
    const talking = Math.floor(Date.now() / 1700);
    [state.self, ...state.peers.values()].forEach((participant, index) => {
      if (participant) participant.speaking = !participant.muted && (talking + index) % 4 === 0;
    });
  }
  followGoat();
}

window.newYearFrame = {
  describe: () => {
    if (env.scenario.view !== 'room') return OUTSIDE_LINES[env.scenario.view];
    return describeView({
      joined: state.joined,
      phase: midnight.phase,
      layout: midnight.layout,
      reason: midnight.reason,
      hat: midnight.hat,
      countdown: midnight.countdown,
      secondsLeft: midnight.secondsLeft,
      past: seasonNow().getTime() >= newYearMidnight(),
      cameras: env.scenario.call === 'cameras',
      screen: env.scenario.call === 'screen',
      phoneChat: mobileCall.enabled && roomUi.chatOpen,
      phone: DEVICES[env.scenario.device].phone,
      still: midnight.still
    });
  }
};

onMounted(async () => {
  await rebuild();
  ticker = window.setInterval(tick, 100);
});

onBeforeUnmount(() => {
  window.clearInterval(ticker);
  media.stop();
});
</script>

<template>
  <template v-if="alive && env.scenario.view === 'lobby'">
    <NewYearLobbyGreeting v-if="!lobbyClosed" @close="lobbyClosed = true" />
    <p v-else>Приветствие закрыто: дальше обычное лобби.</p>
  </template>
  <RoomPage v-else-if="alive" room-id="newyear-dev" :mount-client="mountClient" />
</template>
