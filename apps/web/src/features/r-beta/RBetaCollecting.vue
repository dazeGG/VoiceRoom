<script setup lang="ts">
// Too few minutes for honest numbers yet: how far each mode has got.
import { Button, Dialog, Progress } from '@voiceroom/ui-kit/components';
import { Mic, MonitorUp } from '@lucide/vue';
import { computed } from 'vue';
import { t } from '@/shared/i18n';
import { NEEDED_MINUTES } from './r-beta';
import { minutesText } from './r-beta-copy';
import { useRBetaStore } from './r-beta.store';

const store = useRBetaStore();

const goals = computed(() => {
  const offer = store.offer;
  if (!offer || offer.comparison?.state !== 'collecting') return [];
  return offer.comparison.modes.map((mode) => {
    const have = offer.loads[mode].minutes;
    const need = NEEDED_MINUTES[mode];
    return {
      mode,
      label: mode === 'voice' ? t('Голос') : t('Показ экрана'),
      text: t('{p0} из {p1}', { p0: have ? minutesText(have) : '0', p1: minutesText(need) }),
      share: Math.min(100, (have / need) * 100)
    };
  });
});
</script>

<template>
  <Dialog
    :open="true"
    size="sm"
    :title="t('Сравнение ещё собирается')"
    :description="t('Чтобы цифры были честными, нужно немного поговорить')"
    :outside-close="false"
    :on-close="store.close"
  >
    <div v-for="goal in goals" :key="goal.mode" class="r-goal">
      <p class="r-goal__head">
        <span class="r-goal__name">
          <Mic v-if="goal.mode === 'voice'" aria-hidden="true" />
          <MonitorUp v-else aria-hidden="true" />
          {{ goal.label }}
        </span>
        <strong>{{ goal.text }}</strong>
      </p>
      <Progress label="" variant="meter" size="lg" tone="beta" :value="goal.share" />
    </div>
    <div class="r-compare__actions">
      <Button variant="beta" size="lg" @click="store.download()">{{ t('Скачать VoiceRoom R') }}</Button>
      <Button size="lg" @click="store.close">{{ t('Хорошо') }}</Button>
    </div>
    <p v-if="goals.some((goal) => goal.mode === 'stream')" class="r-fine">
      {{ t('Показ экрана сравним, если вы им пользуетесь.') }}
    </p>
  </Dialog>
</template>
