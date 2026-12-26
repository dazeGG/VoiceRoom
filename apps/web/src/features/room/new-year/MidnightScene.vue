<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue';
import { Avatar, Fireworks, IconButton, Snowfall } from '@voiceroom/ui-kit/components';
import { paceDecorMotion } from '@voiceroom/ui-kit/decor-motion';
import { MicOff, X } from '@lucide/vue';
import { getAvatarPresentation } from '@voiceroom/ui/avatar-presentation';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import FireGoat from '@/shared/components/FireGoat.vue';
import { GOAT_CUE_SECONDS } from '@/shared/season/goat-assets';
import { t } from '@/shared/i18n';
import MidnightHatCard from './MidnightHatCard.vue';
import MidnightVolume from './MidnightVolume.vue';
import { useMidnightStore } from './midnight.store';

// The greeting over the place of the tiles: the goat, the people in a row, the words and the hat.
const midnight = useMidnightStore();
const appearance = useAppearanceStore();

const root = useTemplateRef<HTMLElement>('root');
/** A phone or a laptop: smaller faces, and on a phone no names. */
const narrow = ref(false);
const short = ref(false);
let observer: ResizeObserver | undefined;

onMounted(() => {
  if (typeof ResizeObserver === 'undefined' || !root.value) return;
  observer = new ResizeObserver(([entry]) => {
    if (!entry) return;
    narrow.value = entry.contentRect.width < 480;
    short.value = entry.contentRect.height < 640;
  });
  observer.observe(root.value);
});
onBeforeUnmount(() => observer?.disconnect());

const counting = computed(() => midnight.phase === 'count');
const kicker = computed(() => {
  if (counting.value) return t('До Нового года');
  return midnight.reason === 'day' ? t('1 января') : t('00:00 · 1 января');
});
const faceSize = computed(() => (narrow.value || short.value ? 44 : 56));
/** Past two rows on a phone the last circle counts the rest. */
const cut = computed(() => (narrow.value ? 12 : 24));
const shown = computed(() =>
  midnight.people.length > cut.value ? midnight.people.slice(0, cut.value - 1) : midnight.people
);
const hidden = computed(() => midnight.people.length - shown.value.length);
const snow = computed(() => appearance.festiveDecor && !midnight.still);
/** The six is knocked out at midnight, and the salute begins with it. */
const sinceMidnight = () => midnight.videoOffset() - GOAT_CUE_SECONDS;
</script>

<template>
  <section ref="root" class="midnight-scene" :aria-label="t('Новогоднее поздравление')">
    <template v-if="snow">
      <Snowfall :count="narrow ? 14 : 30" :crystals="false" />
      <Fireworks :elapsed="sinceMidnight" />
    </template>
    <div :class="['midnight-scene__body', { 'midnight-scene__body--crowd': narrow && midnight.people.length > 6 }]">
      <span class="midnight-scene__kicker">{{ kicker }}</span>
      <div class="midnight-scene__goat">
        <div
          :class="['midnight-scene__glow', { 'midnight-scene__glow--still': midnight.still }]"
          aria-hidden="true"
          @animationstart="paceDecorMotion"
        />
        <div class="midnight-scene__drawing">
          <FireGoat :offset="midnight.videoOffset" :still="midnight.still" />
        </div>
      </div>
      <ul class="midnight-scene__people" :aria-label="t('В звонке')">
        <li v-for="{ id, participant, together } in shown" :key="id" class="midnight-scene__person">
          <span class="midnight-scene__face">
            <Avatar
              :name="participant.name"
              :src="getAvatarPresentation(participant).src"
              :size="faceSize"
              :background="getAvatarPresentation(participant).background"
              :foreground="getAvatarPresentation(participant).foreground"
              :speaking="participant.speaking"
              :hat="!counting && together ? 'midnight' : null"
            />
            <span
              v-if="participant.muted"
              class="midnight-scene__muted"
              role="img"
              :aria-label="t('Микрофон выключен')"
            >
              <MicOff :size="12" aria-hidden="true" />
            </span>
          </span>
          <span :class="['midnight-scene__name', { 'midnight-scene__name--hidden': narrow }]">{{
            participant.name
          }}</span>
        </li>
        <li v-if="hidden > 0" class="midnight-scene__person">
          <span class="midnight-scene__more">+{{ hidden }}</span>
        </li>
      </ul>
      <div :class="['midnight-scene__foot', { 'midnight-scene__foot--counting': counting }]">
        <div
          v-if="counting"
          class="midnight-scene__seconds"
          role="timer"
          aria-live="off"
          :aria-label="t('До Нового года {p0} с', { p0: midnight.secondsLeft })"
        >
          {{ midnight.secondsLeft }}
        </div>
        <template v-else>
          <div class="midnight-scene__words">
            <h2 class="midnight-scene__title">{{ t('С Новым годом') }}</h2>
            <p class="midnight-scene__text">{{ midnight.text }}</p>
          </div>
          <!-- Not a tap on the scene: on a phone that shows the dock, right under a finger about to tap again. -->
          <MidnightHatCard v-if="midnight.hat !== 'none'" placement="scene" :large="narrow" @click.stop />
        </template>
      </div>
    </div>
    <div class="midnight-scene__controls">
      <MidnightVolume :size="narrow ? 44 : 40" variant="filled" :vertical="narrow" />
      <IconButton
        :label="counting ? t('Закрыть отсчёт') : t('Закрыть поздравление')"
        variant="filled"
        :size="narrow ? 44 : 40"
        :tooltip="false"
        @click="midnight.collapse"
      >
        <X aria-hidden="true" />
      </IconButton>
    </div>
  </section>
</template>
