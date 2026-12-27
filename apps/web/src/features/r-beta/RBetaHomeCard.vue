<script setup lang="ts">
// A month after the first «Не сейчас» the home screen offers R once more,
// quietly, instead of the window. Closing the card is the second and last no.
import { Button, Card, IconButton } from '@voiceroom/ui-kit/components';
import { X } from '@lucide/vue';
import { computed, onMounted, useId } from 'vue';
import { t } from '@/shared/i18n';
import { wholeTimes } from './r-beta';
import RBetaMascot from './RBetaMascot.vue';
import RBetaRace from './RBetaRace.vue';
import { useRBetaStore } from './r-beta.store';

const store = useRBetaStore();
const titleId = useId();

const gain = computed(() => {
  const value = store.card?.invitation.gain.voiceCpu ?? null;
  return wholeTimes(value) === null ? null : value;
});
const compares = computed(() => (store.card?.comparison?.state ?? 'none') !== 'none');

onMounted(() => void store.loadCard());
</script>

<template>
  <Card v-if="store.card" as="section" variant="beta" class="r-card" :aria-labelledby="titleId">
    <IconButton class="r-card__close" :label="t('Скрыть')" :size="32" @click="store.dismissCard">
      <X aria-hidden="true" />
    </IconButton>
    <RBetaMascot size="card" />
    <div class="r-card__text">
      <h2 :id="titleId">{{ t('Тот же VoiceRoom, только легче') }}</h2>
      <p>
        {{
          gain === null
            ? t('VoiceRoom R — новое приложение для Windows.')
            : t('VoiceRoom R — новое приложение для Windows. Оставляет игре больше процессора.')
        }}
      </p>
      <Button v-if="compares" variant="beta" @click="store.compareFromCard">
        {{ t('Сравнить на моём компьютере') }}
      </Button>
      <Button v-else variant="beta" @click="store.download(store.card)">{{ t('Скачать VoiceRoom R') }}</Button>
    </div>
    <RBetaRace v-if="gain !== null" :gain="gain" :caption="t('Процессор в звонке по замерам тестеров')" />
  </Card>
</template>
