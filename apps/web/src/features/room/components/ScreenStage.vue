<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import { ScreenStage } from '@voiceroom/call/views';
import { useScreenUiStore } from '@voiceroom/call/engine/core/screen-ui.store';
import {
  syncScreenVideoAudio,
  toggleScreenFullscreen,
  toggleScreenMute,
  setScreenVolume
} from '@voiceroom/call/engine/ui/screen-stage-controls';
import { handleScreenStageClick } from '@voiceroom/call/engine/ui/screen-view';
import EmojiText from '@/shared/chat/EmojiText.vue';
import { useScreenStartupDiagnostics } from '../use-screen-startup-diagnostics';

const emit = defineEmits<{ stageChange: [stage: HTMLElement | null] }>();
const screenUi = useScreenUiStore();
const videoEl = shallowRef<HTMLVideoElement | null>(null);
useScreenStartupDiagnostics(videoEl);

const meta = computed(() => screenUi.getScreenMetaView());
const volume = computed(() => screenUi.getStreamVolumeView());
const fullscreen = computed(() => screenUi.getFullscreenView());

function registerElements(stage: HTMLElement | null, video: HTMLVideoElement | null): void {
  screenUi.registerScreenVideo(video);
  screenUi.registerScreenStage(stage);
  emit('stageChange', stage);
  videoEl.value = video;
}
</script>

<template>
  <ScreenStage
    :active-stream="screenUi.activeStream"
    :stage-visible="screenUi.stageVisible"
    :ui-active="screenUi.uiActive"
    :show-placeholder="screenUi.showPlaceholder"
    :show-controls="screenUi.showControls"
    :meta="meta"
    :volume="volume"
    :fullscreen="fullscreen"
    @elements-change="registerElements"
    @stream-attached="syncScreenVideoAudio"
    @interact="handleScreenStageClick"
    @active-change="screenUi.uiActive = $event"
    @toggle-mute="toggleScreenMute"
    @update-volume="setScreenVolume"
    @toggle-fullscreen="void toggleScreenFullscreen()"
  >
    <template #title="{ title }"><EmojiText :text="title" /></template>
  </ScreenStage>
</template>
