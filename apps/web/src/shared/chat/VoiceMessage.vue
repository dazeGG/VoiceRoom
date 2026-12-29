<script setup lang="ts">
// A voice message: play or pause, the waveform that also seeks, the time with
// the unheard dot, and the speed once it has been started.
import { Badge, Button, IconButton, Slider, WaveformBars } from '@voiceroom/ui-kit/components';
import { Pause, Play, RotateCcw } from '@lucide/vue';
import { computed, inject, onBeforeUnmount, useTemplateRef } from 'vue';
import type { Attachment } from '@voiceroom/shared/contracts/messages';
import { isOfficialAccount } from '@voiceroom/shared/official-account';
import { formatNumber, t } from '@/shared/i18n';
import { useVoicePlayback } from './use-voice-playback';
import { voiceTime } from './voice-format';
import { VOICE_THREAD } from './voice-thread';
import { useVoiceStore } from './voice.store';

const { attachment, own, messageId, phone } = defineProps<{
  attachment: Attachment;
  own: boolean;
  messageId: string;
  /** Inside a phone bubble, whose fill is the one a neutral button has. */
  phone?: boolean;
}>();

defineSlots<{
  /** How far an own message got, in the corner of the card. */
  state?(): unknown;
}>();

const touch = window.matchMedia?.('(pointer: coarse)').matches ?? false;
const thread = inject(VOICE_THREAD, null);
const voice = useVoiceStore();

const duration = computed(() => attachment.voice?.durationMs ?? 0);
const peaks = computed(() => attachment.voice?.peaks ?? []);

const { playing, failed, position, started, progress, play, toggle, retry, seek, events } = useVoicePlayback({
  audio: useTemplateRef<HTMLAudioElement>('audio'),
  duration: () => duration.value,
  rate: () => voice.speed,
  // Only the person it was sent to takes the dot away.
  onStarted: () => {
    if (!own && thread) voice.listen(thread.peerId, attachment);
  },
  onEnded: () => thread?.ended(messageId)
});

const time = computed(() =>
  started.value ? `${voiceTime(position.value)} / ${voiceTime(duration.value)}` : voiceTime(duration.value)
);
const neutral = computed(() => (phone ? 'outline' : 'filled'));
const unheard = computed(() => {
  // Support answers from the staff console, which marks nothing: the dot would stay for good.
  if (own && thread && isOfficialAccount({ id: thread.peerId })) return false;
  return voice.isUnheard(attachment);
});
const speedLabel = computed(() => t('Скорость {p0}×', { p0: voice.speed }));
const speedText = computed(() => `${formatNumber(voice.speed)}×`);

const withdraw = thread?.register(messageId, () => void play());
onBeforeUnmount(() => withdraw?.());
</script>

<template>
  <div
    class="voice-message"
    :class="{ 'voice-message--own': own }"
    role="group"
    :aria-label="t('Голосовое сообщение')"
    data-vr-part="attachment"
  >
    <IconButton
      v-if="failed"
      pill
      :variant="neutral"
      :size="touch ? 44 : 40"
      :label="t('Повторить воспроизведение')"
      @click="retry"
    >
      <RotateCcw aria-hidden="true" />
    </IconButton>
    <IconButton
      v-else
      pill
      :variant="playing ? 'primary' : neutral"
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
        :size="touch ? 'lg' : 'md'"
        :max="Math.max(1, duration)"
        :show-fill="false"
        :aria-label="t('Позиция в записи')"
        :aria-value-text="t('{p0} из {p1}', { p0: voiceTime(position), p1: voiceTime(duration) })"
        @value-change="seek"
      >
        <template #background>
          <WaveformBars fill :peaks="peaks" :progress="progress" />
        </template>
      </Slider>
      <div class="voice-message__foot">
        <span v-if="failed" class="voice-message__error" role="alert">{{ t('Не удалось воспроизвести') }}</span>
        <template v-else>
          <span class="voice-message__time">{{ time }}</span>
          <Badge
            v-if="unheard"
            variant="dot"
            size="xs"
            :label="own ? t('Собеседник ещё не прослушал') : t('Не прослушано')"
          />
          <Button
            v-if="started"
            class="voice-message__speed"
            size="xxs"
            :variant="phone ? 'outline' : undefined"
            :aria-label="speedLabel"
            @click="voice.nextSpeed()"
          >
            {{ speedText }}
          </Button>
        </template>
        <span v-if="$slots.state" class="voice-message__state"><slot name="state" /></span>
      </div>
    </div>
    <audio ref="audio" :src="attachment.url ?? undefined" preload="none" v-on="events"></audio>
  </div>
</template>
