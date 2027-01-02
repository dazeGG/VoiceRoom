<script setup lang="ts">
import { Garland, Pressable } from '@voiceroom/ui-kit/components';
// The call on a phone in portrait: it covers the room page with a full-screen
// layout (grid, focus, or two people face to face) whose controls hide
// themselves. Opening someone's screen hands the page back to the room stage.
import { t } from '@/shared/i18n';
import { MicOff } from '@lucide/vue';
import { computed, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue';
import { state as roomClientState } from '@voiceroom/call/engine/core/room-runtime.store';
import { isMicrophoneShownMuted } from '@voiceroom/call/engine/core/microphone-mute';
import { useMobileCallUiStore } from '@/features/room/mobile-call-ui.store';
import MidnightScene from '@/features/room/new-year/MidnightScene.vue';
import MidnightSky from '@/features/room/new-year/MidnightSky.vue';
import NewYearTimer from '@/features/room/new-year/NewYearTimer.vue';
import { useMidnightStore } from '@/features/room/new-year/midnight.store';
import { useRoomUiStore } from '@/features/room/room-ui.store';
import { getDesktopBoundaryPolicy } from '@/platform/desktop-boundary';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import MidnightBanner from './MidnightBanner.vue';
import MobileCallDock from './MobileCallDock.vue';
import MobileCallFocus from './MobileCallFocus.vue';
import MobileCallGrid from './MobileCallGrid.vue';
import MobileCallPip from './MobileCallPip.vue';
import MobileCallTile from './MobileCallTile.vue';
import MobileCallTopbar from './MobileCallTopbar.vue';
import MobileCameraFlip from './MobileCameraFlip.vue';
import RoomCallTimer from './RoomCallTimer.vue';
import RoomVoiceFailure from './RoomVoiceFailure.vue';

const props = defineProps<{ onOpenSettings?: (() => void) | undefined; settingsOpen?: boolean }>();
const mobileCall = useMobileCallUiStore();
const roomUi = useRoomUiStore();
const appearance = useAppearanceStore();
const mediaSettingsOpen = ref(false);
const midnight = useMidnightStore();

// The greeting's row has no fixed height: the tiles start under whatever it takes.
const row = useTemplateRef<HTMLElement>('row');
const rowHeight = ref(0);
watch(
  row,
  (element, _previous, onCleanup) => {
    rowHeight.value = 0;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => (rowHeight.value = element.offsetHeight));
    observer.observe(element);
    onCleanup(() => observer.disconnect());
  },
  { flush: 'post' }
);

const active = computed(() => mobileCall.isMobileCallActive());
const scene = computed(() => mobileCall.getMobileCallScene());
// Full screen myself, my camera switch sits over my name, clear of the picture-in-picture.
const selfBigFlip = computed(
  () => scene.value.kind === 'duo' && scene.value.big.isLocal && Boolean(roomClientState.localCameraStream)
);

function restartChromeTimer(): void {
  mobileCall.restartChromeTimer(() => roomUi.chatOpen || Boolean(props.settingsOpen) || mediaSettingsOpen.value);
}

// The controls start hiding as soon as the call shows them, and again once a
// menu or the chat over the call closes.
watch(
  [
    active,
    () => mobileCall.chromeVisible,
    () => roomUi.chatOpen,
    () => mobileCall.outputOpen,
    () => props.settingsOpen,
    mediaSettingsOpen
  ],
  ([isActive, chromeVisible], _before, onCleanup) => {
    if (!isActive) mediaSettingsOpen.value = false;
    if (!isActive || !chromeVisible) return;
    restartChromeTimer();
    onCleanup(mobileCall.stopChromeTimer);
  },
  { immediate: true }
);

// The boxes that lay the tiles out. A tap that lands on one of them, not on
// anything inside it, hit empty space.
const EMPTY_SPACE = [
  'mobile-call',
  'mobile-call__content',
  'mobile-call__row',
  'mobile-call-grid',
  'mobile-call-grid__pages',
  'mobile-call-grid__page',
  'mobile-call-focus',
  'mobile-call-focus__strip',
  'mobile-call-focus__strip-divider',
  'mobile-call-focus__strip-scroller'
];
let pressed: EventTarget | null = null;

// Any touch on the call restarts the countdown that hides the controls.
function handlePress(event: PointerEvent): void {
  pressed = event.target;
  restartChromeTimer();
}

// The same as a tap on a tile. A press that began elsewhere was a drag; one on
// the picture-in-picture never gets here.
function tapSpace({ target }: MouseEvent): void {
  const began = pressed;
  pressed = null;
  if (target !== began || !(target instanceof Element)) return;
  if (!EMPTY_SPACE.some((name) => target.classList.contains(name))) return;
  if (scene.value.kind === 'duo') mobileCall.tapStage({ pipExpanded: scene.value.pipExpanded });
  else mobileCall.toggleChrome();
}

onMounted(() => {
  mobileCall.setMobileCallEnabled(getDesktopBoundaryPolicy().platformClass === 'mobile');
});

onUnmounted(() => {
  mobileCall.resetMobileCall();
  mobileCall.setMobileCallEnabled(false);
});
</script>

<template>
  <div
    v-if="active"
    :class="[
      'mobile-call',
      `mobile-call--${scene.kind}`,
      {
        'mobile-call--chrome-hidden': !mobileCall.chromeVisible,
        'mobile-call--festive': appearance.festiveDecor
      }
    ]"
    :style="{ '--mc-row': `${rowHeight}px` }"
    @pointerdown="handlePress"
    @click="tapSpace"
  >
    <template v-if="scene.kind === 'duo'">
      <div class="mobile-call__bleed">
        <MobileCallTile
          :participant="scene.big"
          variant="bleed"
          @tap="mobileCall.tapStage({ pipExpanded: scene.pipExpanded })"
        />
      </div>
      <div v-if="selfBigFlip" class="mobile-call__bleed-controls" :inert="mobileCall.chromeVisible ? undefined : true">
        <MobileCameraFlip />
      </div>
    </template>

    <div ref="row" class="mobile-call__row">
      <div
        v-if="midnight.countdown"
        class="mobile-call__countdown"
        :inert="mobileCall.chromeVisible ? undefined : true"
      >
        <NewYearTimer variant="pill" />
      </div>
      <MidnightBanner />
    </div>

    <div class="mobile-call__content" data-vr-part="stage">
      <!-- The scene stands where the tiles take the tap that shows the controls. -->
      <MidnightScene v-if="midnight.sceneActive" @click="mobileCall.showChrome" />
      <MobileCallPip
        v-else-if="scene.kind === 'duo'"
        :key="scene.pip.id"
        :scene="scene"
        :corner="mobileCall.pipCorner"
      />
      <MobileCallFocus v-else-if="scene.kind === 'focus'" :big="scene.big" :self="scene.self" :strip="scene.strip" />
      <MobileCallGrid v-else :pages="scene.pages" :voice-only="scene.voiceOnly" />
    </div>

    <MidnightSky />

    <!-- Hidden controls leave the tab order and the screen reader with the picture. -->
    <div class="mobile-call__chrome" :inert="mobileCall.chromeVisible ? undefined : true">
      <MobileCallTopbar :duo="scene.kind === 'duo'" @media-settings-open-change="mediaSettingsOpen = $event" />
      <div v-if="appearance.festiveDecor" class="mobile-call__garland">
        <Garland />
      </div>
      <MobileCallDock :on-open-settings="onOpenSettings" />
    </div>

    <RoomVoiceFailure v-if="roomClientState.voiceRecoveryFailed" class="mobile-call__voice-failure" />

    <Pressable
      class="mobile-call__bubble"
      :aria-label="t('Показать управление')"
      :inert="mobileCall.chromeVisible || undefined"
      @click="mobileCall.showChrome"
    >
      <RoomCallTimer variant="bubble" />
      <MicOff v-if="roomClientState.joined && isMicrophoneShownMuted()" :size="14" aria-hidden="true" />
    </Pressable>
  </div>
</template>
