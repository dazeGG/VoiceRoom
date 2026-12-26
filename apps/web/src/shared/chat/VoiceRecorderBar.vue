<script setup lang="ts">
// Takes the composer's place from the first word of a voice message until it is
// sent or deleted: the recording, then its preview.
import { IconButton, Slider, Spinner, WaveformBars } from '@voiceroom/ui-kit/components';
import { ArrowUp, Pause, Play, RotateCcw, Square, Trash2 } from '@lucide/vue';
import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue';
import { VOICE_MAX_DURATION_MS } from '@voiceroom/shared/contracts/media';
import { t } from '@/shared/i18n';
import { useVoicePlayback } from './use-voice-playback';
import { voiceTime } from './voice-format';
import type { VoiceNoteStore } from './voice-note-store';

/** The end of the limit, when the time counts down instead. */
const ENDING_MS = 30_000;

const { store, portrait } = defineProps<{ store: VoiceNoteStore; portrait?: boolean }>();

const emit = defineEmits<{ send: []; stop: []; delete: [] }>();

const size = computed(() => (portrait ? 44 : 32));
const capturing = computed(() => store.phase === 'starting' || store.phase === 'recording');
const kept = computed(() => store.phase === 'recorded' || store.phase === 'failed');
const remaining = computed(() => VOICE_MAX_DURATION_MS - store.elapsedMs);
const ending = computed(() => store.phase === 'recording' && remaining.value <= ENDING_MS);

const { playing, failed, position, started, progress, pause, toggle, retry, seek, events } = useVoicePlayback({
  audio: useTemplateRef<HTMLAudioElement>('audio'),
  duration: () => store.elapsedMs
});

const time = computed(() => {
  if (ending.value) return t('осталось {p0}', { p0: voiceTime(Math.ceil(remaining.value / 1000) * 1000) });
  return voiceTime(started.value ? position.value : store.elapsedMs);
});

// The preview plays the recorded file itself; its address lives as long as the bar.
const previewUrl = ref('');

function revokePreview(): void {
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value);
  previewUrl.value = '';
}

watch(
  () => store.file,
  (file) => {
    revokePreview();
    if (file) previewUrl.value = URL.createObjectURL(file);
  },
  { immediate: true }
);
onBeforeUnmount(revokePreview);

function send(): void {
  pause();
  emit('send');
}
</script>

<template>
  <div
    class="voice-recorder"
    :class="{ 'voice-recorder--portrait': portrait }"
    role="group"
    :aria-label="t('Запись голосового сообщения')"
  >
    <p v-if="store.phase === 'failed'" class="voice-recorder__error" role="alert">{{ store.error }}</p>
    <div class="voice-recorder__row">
      <IconButton :label="t('Удалить запись')" :size="size" variant="danger" @click="emit('delete')">
        <Trash2 aria-hidden="true" />
      </IconButton>
      <IconButton
        v-if="kept"
        pill
        variant="filled"
        :size="size"
        :label="failed ? t('Повторить воспроизведение') : playing ? t('Пауза') : t('Прослушать')"
        @click="failed ? retry() : toggle()"
      >
        <RotateCcw v-if="failed" aria-hidden="true" />
        <Pause v-else-if="playing" aria-hidden="true" />
        <Play v-else aria-hidden="true" />
      </IconButton>
      <span v-else class="voice-recorder__slot" aria-hidden="true">
        <span
          v-if="capturing"
          class="voice-recorder__dot"
          :class="{ 'voice-recorder__dot--live': store.phase === 'recording' }"
        ></span>
      </span>
      <span class="voice-recorder__time" :class="{ 'voice-recorder__time--ending': ending }" role="timer">
        {{ time }}
      </span>
      <span class="voice-recorder__wave">
        <WaveformBars v-if="capturing" live :peaks="store.peaks" :progress="0" />
        <Slider
          v-else-if="kept"
          v-model="position"
          class="voice-recorder__seek"
          variant="bare"
          :size="portrait ? 'lg' : 'md'"
          :max="Math.max(1, store.elapsedMs)"
          :show-fill="false"
          :aria-label="t('Позиция в записи')"
          :aria-value-text="t('{p0} из {p1}', { p0: voiceTime(position), p1: voiceTime(store.elapsedMs) })"
          @value-change="seek"
        >
          <template #background>
            <WaveformBars fill :peaks="store.peaks" :progress="progress" />
          </template>
        </Slider>
        <WaveformBars v-else fill :peaks="store.peaks" :progress="1" />
      </span>
      <IconButton
        v-if="capturing"
        variant="filled"
        :pill="portrait"
        :size="size"
        :label="t('Остановить и прослушать')"
        :disabled="store.phase === 'starting'"
        @click="emit('stop')"
      >
        <Square aria-hidden="true" />
      </IconButton>
      <span v-if="store.phase === 'uploading'" class="voice-recorder__slot">
        <Spinner :label="t('Отправляем голосовое сообщение')" />
      </span>
      <IconButton
        v-else
        :pill="portrait"
        variant="primary"
        :size="size"
        :label="store.phase === 'failed' ? t('Повторить отправку') : t('Отправить')"
        :disabled="store.phase === 'starting'"
        @click="send"
      >
        <RotateCcw v-if="store.phase === 'failed'" aria-hidden="true" />
        <ArrowUp v-else aria-hidden="true" />
      </IconButton>
    </div>
    <audio v-if="previewUrl" ref="audio" :src="previewUrl" preload="metadata" v-on="events"></audio>
  </div>
</template>
