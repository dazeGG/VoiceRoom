<script setup lang="ts">
// Takes the composer's place from the first word of a voice message until it is
// sent or deleted.
import { IconButton, Spinner, WaveformBars } from '@voiceroom/ui-kit/components';
import { ArrowUp, RotateCcw, Trash2 } from '@lucide/vue';
import { computed } from 'vue';
import { t } from '@/shared/i18n';
import { voiceTime } from './voice-format';
import type { VoiceNoteStore } from './voice-note-store';

const { store, portrait } = defineProps<{ store: VoiceNoteStore; portrait?: boolean }>();

const emit = defineEmits<{ send: []; delete: [] }>();

const size = computed(() => (portrait ? 44 : 32));
const time = computed(() => voiceTime(store.elapsedMs));
</script>

<template>
  <div class="voice-recorder" role="group" :aria-label="t('Запись голосового сообщения')">
    <p v-if="store.phase === 'failed'" class="voice-recorder__error" role="alert">{{ store.error }}</p>
    <div class="voice-recorder__row">
      <IconButton :label="t('Удалить запись')" :size="size" variant="danger" @click="emit('delete')">
        <Trash2 aria-hidden="true" />
      </IconButton>
      <span
        class="voice-recorder__dot"
        :class="{ 'voice-recorder__dot--live': store.phase === 'recording' }"
        aria-hidden="true"
      ></span>
      <span class="voice-recorder__time" role="timer">{{ time }}</span>
      <span class="voice-recorder__wave">
        <WaveformBars class="voice-recorder__bars" :peaks="store.peaks" :progress="1" />
      </span>
      <Spinner v-if="store.phase === 'uploading'" :label="t('Отправляем голосовое сообщение')" />
      <IconButton
        v-else
        pill
        variant="primary"
        :size="size"
        :label="store.phase === 'failed' ? t('Повторить отправку') : t('Отправить')"
        :disabled="store.phase === 'starting'"
        @click="emit('send')"
      >
        <RotateCcw v-if="store.phase === 'failed'" aria-hidden="true" />
        <ArrowUp v-else aria-hidden="true" />
      </IconButton>
    </div>
  </div>
</template>
