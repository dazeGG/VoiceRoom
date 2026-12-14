<script setup lang="ts">
import { computed, onBeforeUnmount } from 'vue';
import { ScreenStage } from '@voiceroom/call/views';
import { useScreenUiStore } from '@voiceroom/call/engine/core/screen-ui.store';
import {
  bindScreenStageIdleUi,
  setScreenVolume,
  syncScreenVideoAudio,
  toggleScreenFullscreen,
  toggleScreenMute
} from '@voiceroom/call/engine/ui/screen-stage-controls';

defineProps<{ soundOnly: boolean }>();
const emit = defineEmits<{ close: [] }>();
const screen = useScreenUiStore();
const listeners = new AbortController();
onBeforeUnmount(() => listeners.abort());
const meta = computed(() => screen.getScreenMetaView());
const volume = computed(() => screen.getStreamVolumeView());
const fullscreen = computed(() => screen.getFullscreenView());

function interact({ target }: Event): void {
  if (target instanceof Element && !target.closest('.screen-view-controls, .screen-meta')) emit('close');
}

function registerElements(stage: HTMLElement | null, video: HTMLVideoElement | null): void {
  screen.registerScreenStage(stage);
  screen.registerScreenVideo(video);
  if (stage) bindScreenStageIdleUi(listeners.signal);
}
</script>

<template>
  <ScreenStage
    :active-stream="screen.activeStream"
    :stage-visible="screen.stageVisible"
    :ui-active="screen.uiActive"
    :show-placeholder="screen.showPlaceholder"
    :show-controls="screen.showControls || soundOnly"
    :meta="meta"
    :volume="volume"
    :fullscreen="fullscreen"
    @elements-change="registerElements"
    @stream-attached="syncScreenVideoAudio"
    @interact="interact"
    @active-change="screen.uiActive = $event"
    @toggle-mute="toggleScreenMute"
    @update-volume="setScreenVolume"
    @toggle-fullscreen="toggleScreenFullscreen()"
  />
</template>
