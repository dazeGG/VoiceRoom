<script setup lang="ts">
// A voice message: play or pause, the waveform that also seeks, and the time.
import { IconButton, Slider, WaveformBars } from '@voiceroom/ui-kit/components';
import { Pause, Play, RotateCcw } from '@lucide/vue';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import type { Attachment } from '@voiceroom/shared/contracts/messages';
import { useCallActivityStore } from '@/shared/call-activity.store';
import { t } from '@/shared/i18n';
import { voiceTime } from './voice-format';
import { claimPlayback, releasePlayback } from './voice-player';

const { attachment, own } = defineProps<{ attachment: Attachment; own: boolean }>();

const audio = ref<HTMLAudioElement | null>(null);
const playing = ref(false);
const failed = ref(false);
/** Milliseconds into the recording. */
const position = ref(0);
const touch = window.matchMedia?.('(pointer: coarse)').matches ?? false;
const callActivity = useCallActivityStore();

// The recorder's own measure: a recorded stream often has no length of its own.
const duration = computed(() => attachment.voice?.durationMs ?? 0);
const peaks = computed(() => attachment.voice?.peaks ?? []);
const progress = computed(() => (duration.value ? position.value / duration.value : 0));
const time = computed(() => voiceTime(playing.value || position.value ? position.value : duration.value));

function pause(): void {
  if (!playing.value) return;
  playing.value = false;
  audio.value?.pause();
}

async function play(): Promise<void> {
  const element = audio.value;
  if (!element) return;
  claimPlayback(pause);
  playing.value = true;
  try {
    await element.play();
  } catch (error) {
    // A pause that came before playback began rejects too; that is no failure.
    if (!playing.value || (error instanceof DOMException && error.name === 'AbortError')) return;
    fail();
  }
}

function toggle(): void {
  if (playing.value) pause();
  else void play();
}

function fail(): void {
  playing.value = false;
  failed.value = true;
  releasePlayback(pause);
}

function retry(): void {
  failed.value = false;
  audio.value?.load();
  void play();
}

function applyPosition(): void {
  const element = audio.value;
  if (element && position.value && Math.abs(element.currentTime * 1000 - position.value) > 500) {
    element.currentTime = position.value / 1000;
  }
}

function seek(milliseconds: number): void {
  position.value = milliseconds;
  if (audio.value) audio.value.currentTime = milliseconds / 1000;
}

function onTimeUpdate(): void {
  if (!playing.value || !audio.value) return;
  position.value = Math.min(duration.value, audio.value.currentTime * 1000);
}

function onEnded(): void {
  playing.value = false;
  position.value = 0;
  releasePlayback(pause);
}

watch(
  () => callActivity.active,
  (active) => {
    if (active) pause();
  }
);

onBeforeUnmount(() => {
  pause();
  releasePlayback(pause);
});
</script>

<template>
  <div class="voice-message" :class="{ 'voice-message--own': own }" role="group" :aria-label="t('Голосовое сообщение')">
    <IconButton
      v-if="failed"
      pill
      variant="filled"
      :size="touch ? 44 : 40"
      :label="t('Повторить воспроизведение')"
      @click="retry"
    >
      <RotateCcw aria-hidden="true" />
    </IconButton>
    <IconButton
      v-else
      pill
      variant="primary"
      :size="touch ? 44 : 40"
      :label="playing ? t('Пауза') : t('Слушать')"
      @click="toggle"
    >
      <Pause v-if="playing" aria-hidden="true" />
      <Play v-else aria-hidden="true" />
    </IconButton>
    <!-- Seeking is its own gesture: it must not start a swipe or a long press on the message. -->
    <div class="voice-message__body" @pointerdown.stop>
      <Slider
        v-model="position"
        variant="bare"
        :max="Math.max(1, duration)"
        :show-fill="false"
        :aria-label="t('Позиция в записи')"
        :aria-value-text="t('{p0} из {p1}', { p0: voiceTime(position), p1: voiceTime(duration) })"
        @value-change="seek"
      >
        <template #background>
          <WaveformBars class="voice-message__wave" :peaks="peaks" :progress="progress" />
        </template>
      </Slider>
      <span v-if="failed" class="voice-message__error" role="alert">{{ t('Не удалось воспроизвести') }}</span>
      <span v-else class="voice-message__time">{{ time }}</span>
    </div>
    <audio
      ref="audio"
      :src="attachment.url ?? undefined"
      preload="none"
      @timeupdate="onTimeUpdate"
      @loadedmetadata="applyPosition"
      @playing="applyPosition"
      @pause="playing = false"
      @ended="onEnded"
      @error="fail"
    ></audio>
  </div>
</template>
