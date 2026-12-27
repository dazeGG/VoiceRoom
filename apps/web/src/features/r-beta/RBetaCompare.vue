<script setup lang="ts">
// «VoiceRoom на вашем компьютере»: the person's own medians beside the forecast.
// One clock drives every number and bar, on opening and on each tab change.
import { Button, Dialog, SegmentControl } from '@voiceroom/ui-kit/components';
import { Cpu, MemoryStick, Mic, MonitorUp } from '@lucide/vue';
import { computed, nextTick, ref } from 'vue';
import { formatNumber, t } from '@/shared/i18n';
import { MODES, type Forecast, type Mode } from './r-beta';
import { megabytesText, minutesText, percentText, timesLess } from './r-beta-copy';
import RBetaMetric from './RBetaMetric.vue';
import { useRBetaStore } from './r-beta.store';
import { useTween } from './use-tween';

const store = useRBetaStore();

const forecasts = computed<Partial<Record<Mode, Forecast>>>(() =>
  store.offer?.comparison?.state === 'ready' ? store.offer.comparison.forecasts : {}
);

const preferred: Mode = store.call?.kind === 'stream' ? 'stream' : 'voice';
const chosen = ref<Mode>(preferred);
const mode = computed<Mode>(() =>
  forecasts.value[chosen.value] ? chosen.value : (MODES.find((other) => forecasts.value[other]) ?? chosen.value)
);
const forecast = computed(() => forecasts.value[mode.value]);
const options = computed(() =>
  MODES.map((value) => ({
    value,
    label: value === 'voice' ? t('Голос') : t('Показ экрана'),
    disabled: !forecasts.value[value]
  }))
);

const { progress, run } = useTween(350, 1100);

function choose(next: string): void {
  const picked = MODES.find((value) => value === next);
  if (!picked || picked === mode.value) return;
  chosen.value = picked;
  void nextTick(run);
}

const description = computed(() => {
  const p0 = minutesText(store.offer?.loads[mode.value].minutes ?? 0);
  return mode.value === 'voice'
    ? t('По вашим звонкам за последнее время: {p0}', { p0 })
    : t('По вашим стримам за последнее время: {p0}', { p0 });
});

const approximately = (text: string) => `≈ ${text}`;
const between = (from: number, to: number) => from + (to - from) * progress.value;
const tenth = (value: number) => Math.round(value * 10) / 10;

const processor = computed(() => {
  const value = forecast.value;
  if (!value) return null;
  const at = between(value.cpu, value.cpuAfter);
  // The figure grows from «в 1 раз» with the same bar that shrinks.
  const whole = value.times >= 2 && Number.isInteger(value.times);
  const reached = at > 0 ? value.cpu / at : value.times;
  const times =
    progress.value === 1
      ? value.times
      : Math.min(value.times, Math.max(1, whole ? Math.floor(reached) : Math.floor(reached * 10) / 10));
  return {
    gain: { shown: timesLess(times), final: timesLess(value.times), label: t('меньше процессора') },
    now: percentText(value.cpu),
    after: {
      shown: approximately(percentText(tenth(at))),
      final: approximately(percentText(value.cpuAfter)),
      share: (at / value.cpu) * 100
    }
  };
});

const memory = computed(() => {
  const value = forecast.value;
  if (!value) return null;
  const at = between(value.memoryMb, value.memoryAfterMb);
  const saved = (mb: number) => t('На {p0} МБ', { p0: formatNumber(mb) });
  return {
    gain: {
      shown: saved(Math.round((value.memoryMb - at) / 10) * 10),
      final: saved(value.savedMb),
      label: t('меньше памяти')
    },
    now: megabytesText(value.memoryMb),
    after: {
      shown: approximately(megabytesText(Math.round(at / 10) * 10)),
      final: approximately(megabytesText(value.memoryAfterMb)),
      share: (at / value.memoryMb) * 100
    }
  };
});
</script>

<template>
  <Dialog
    :open="true"
    :title="t('VoiceRoom на вашем компьютере')"
    :description="description"
    :outside-close="false"
    :on-close="store.close"
  >
    <SegmentControl
      class="r-compare__tabs"
      v-bind="{ ariaLabel: t('Чем вы заняты') }"
      :options="options"
      :value="mode"
      @change="choose"
    >
      <template #icon="{ option }">
        <Mic v-if="option.value === 'voice'" />
        <MonitorUp v-else />
      </template>
    </SegmentControl>
    <div v-if="processor && memory" :key="mode" class="r-compare__columns">
      <RBetaMetric :icon="Cpu" v-bind="processor" :note="t('Прогноз по замерам тестеров')" />
      <RBetaMetric :icon="MemoryStick" v-bind="memory" />
    </div>
    <div class="r-compare__actions">
      <Button variant="beta" size="lg" @click="store.download()">{{ t('Скачать VoiceRoom R') }}</Button>
      <Button variant="plain" size="lg" @click="store.showHow">{{ t('Как мы считаем') }}</Button>
    </div>
    <p class="r-fine">
      {{
        t(
          'Считается на вашем компьютере и никуда не отправляется. Игру не ускорит, но оставит ей больше процессора и памяти.'
        )
      }}
    </p>
  </Dialog>
</template>
