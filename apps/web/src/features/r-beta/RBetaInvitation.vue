<script setup lang="ts">
// The invitation shown after a stream or a long call. It claims only what the
// API's numbers carry; without them it names the features alone.
import { Button, Dialog } from '@voiceroom/ui-kit/components';
import { AudioLines, Clapperboard, Gamepad2, Headphones } from '@lucide/vue';
import { computed } from 'vue';
import { t } from '@/shared/i18n';
import { HOLD_MS, wholeTimes, type InvitationKind } from './r-beta';
import { minutesText, tagline } from './r-beta-copy';
import RBetaMascot from './RBetaMascot.vue';
import RBetaRace from './RBetaRace.vue';
import { useRBetaStore } from './r-beta.store';

const props = defineProps<{ kind: InvitationKind; durationMs: number; shareMs: number }>();

const store = useRBetaStore();

const gain = computed(() => {
  const known = store.offer?.invitation.gain;
  if (!known || props.kind === 'web') return null;
  const value = props.kind === 'stream' ? known.streamCpu : known.voiceCpu;
  return wholeTimes(value) === null ? null : value;
});

const done = computed(() =>
  props.kind === 'voice'
    ? t('Звонок закончился, {p0}', { p0: minutesText(props.durationMs / 60_000) })
    : t('Стрим закончился, {p0}', { p0: minutesText(props.shareMs / 60_000) })
);

const line = computed(() => {
  if (props.kind === 'web') return t('Играйте и смотрите кино вместе');
  const times = wholeTimes(gain.value);
  if (times === null) return t('Для стримов и кино');
  return tagline(props.kind === 'stream' ? 'stream' : 'voice', times);
});

const features = computed(() => {
  if (props.kind === 'voice') return [];
  const web = props.kind === 'web';
  return [
    { icon: Gamepad2, title: t('2K, 60 кадров'), text: web ? t('Для быстрых игр') : t('Сейчас предел 1080p') },
    { icon: Clapperboard, title: t('Кино вместе'), text: t('Во весь экран, до 2K') },
    web
      ? { icon: Headphones, title: t('Без эха'), text: t('Друзья не слышат себя') }
      : { icon: AudioLines, title: t('Звук окна'), text: t('Без музыки и уведомлений') }
  ];
});

// A browser cannot measure itself, and nothing honest to compare leaves the download.
const compares = computed(() => props.kind !== 'web' && store.comparable);
</script>

<template>
  <Dialog
    :open="true"
    title="VoiceRoom R"
    trim="spotlight"
    tone="beta"
    initial-focus=".r-promo"
    :outside-close="false"
    :close-disabled="store.held"
    :close-hold-ms="store.held ? HOLD_MS : undefined"
    :close-label="store.held ? t('Закрыть, станет доступно через несколько секунд') : t('Закрыть')"
    :on-close="store.decline"
  >
    <div class="r-promo" tabindex="-1">
      <p class="r-promo__done">{{ done }}</p>
      <RBetaMascot size="window" />
      <p class="r-promo__title" aria-hidden="true">VoiceRoom R</p>
      <p class="r-promo__tagline">{{ line }}</p>
      <RBetaRace v-if="gain !== null" :gain="gain" />
      <ul v-if="features.length" class="r-promo__features">
        <li v-for="(feature, index) in features" :key="feature.title" :class="`r-promo__feature--${index + 1}`">
          <span class="r-chip" aria-hidden="true"><component :is="feature.icon" /></span>
          <strong>{{ feature.title }}</strong>
          <span>{{ feature.text }}</span>
        </li>
      </ul>
      <div class="r-promo__actions">
        <Button v-if="compares" class="r-promo__main" variant="beta" size="xl" @click="store.showComparison">
          {{ t('Сравнить на моём компьютере') }}
        </Button>
        <Button v-else class="r-promo__main" variant="beta" size="xl" @click="store.download()">
          {{ t('Скачать VoiceRoom R') }}
        </Button>
        <span class="r-promo__later" :class="{ 'r-promo__later--held': store.held }">
          <Button variant="plain" size="sm" :disabled="store.held" @click="store.decline">{{ t('Не сейчас') }}</Button>
        </span>
      </div>
      <p class="r-fine">
        {{
          kind === 'web' || gain === null
            ? t('Для Windows. Нужен аккаунт VoiceRoom. Качество зависит от компьютера и интернета')
            : t('По замерам тестеров, на вашем компьютере может отличаться')
        }}
      </p>
    </div>
  </Dialog>
</template>
