<script setup lang="ts">
// The window after a stream or a long call. In the Windows app it compares R
// with what the person runs now; in a browser it says what R can do.
import { Button, Dialog, Tag } from '@voiceroom/ui-kit/components';
import { Clapperboard, Layers, MonitorUp } from '@lucide/vue';
import { computed } from 'vue';
import { formatNumber, t } from '@/shared/i18n';
import { HOLD_MS } from './r-beta';
import RBetaMascot from './RBetaMascot.vue';
import RBetaNumber from './RBetaNumber.vue';
import { useRBetaStore } from './r-beta.store';

const store = useRBetaStore();

const tagline = computed(() => [
  store.desktopApp ? t('Тот же VoiceRoom, переписанный на Rust') : t('Приложение для Windows на Rust, всего 26 МБ'),
  t('Ищем первых тестеров')
]);

const megabytes = (value: string) => t('{p0} МБ', { p0: value });
const percent = (value: string) => t('{p0} %', { p0: value });
const picture = (height: string) => t('{p0}p, {p1} к/с', { p0: height, p1: 60 });

const numbers = computed(() => [
  {
    gain: t('В 4 раза'),
    mark: '*',
    label: t('меньше памяти'),
    now: { text: megabytes(formatNumber(430)), value: 430, share: 100 },
    after: { value: 100, share: 23, text: megabytes }
  },
  {
    gain: t('В 2 раза'),
    mark: '*',
    label: t('меньше процессора'),
    now: { text: percent(formatNumber(1.8)), value: 1.8, share: 100 },
    after: { value: 0.8, share: 44, decimals: 1, text: percent }
  },
  {
    gain: t('2K, 60 к/с'),
    mark: '**',
    label: t('стримы игр и кино'),
    now: { text: t('{p0}p, {p1} к/с', { p0: '1080', p1: 30 }), value: 1080, share: 28 },
    // A height is not written with a thousands separator, so it is formatted here.
    after: { value: 1440, share: 100, text: (value: string) => picture(value.replace(/\D/g, '')) }
  }
]);

const features = computed(() => [
  { icon: MonitorUp, title: t('Стримы 2K, 60 к/с'), mark: '*', text: t('В браузере 720p, 30 к/с') },
  { icon: Clapperboard, title: t('Кино вместе'), mark: '', text: t('Со звуком\nи без эха') },
  { icon: Layers, title: t('Оверлей в играх'), mark: '', text: t('Видно, кто\nсейчас говорит') }
]);

const footnotes = computed(() =>
  store.desktopApp
    ? [
        t('* Результаты тестов на железе тестеров, на вашем компьютере могут отличаться'),
        t('** Нужны экран больше 1080p и видеокарта с кодировщиком')
      ]
    : [t('* Нужны экран больше 1080p и видеокарта с кодировщиком'), t('В браузере всё останется как было')]
);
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
      <RBetaMascot />
      <Tag variant="beta">{{ t('Закрытый тест') }}</Tag>
      <p class="r-promo__title" aria-hidden="true">VoiceRoom R</p>
      <p class="r-promo__tagline">
        <span v-for="line in tagline" :key="line">{{ line }}</span>
      </p>
      <ul v-if="store.desktopApp" class="r-promo__numbers">
        <RBetaNumber
          v-for="(number, index) in numbers"
          :key="number.label"
          v-bind="number"
          :delay-ms="650 + index * 130"
        />
      </ul>
      <ul v-else class="r-promo__features">
        <li v-for="feature in features" :key="feature.title">
          <span class="r-chip" aria-hidden="true"><component :is="feature.icon" /></span>
          <strong
            >{{ feature.title }}<sup v-if="feature.mark">{{ feature.mark }}</sup></strong
          >
          <span>{{ feature.text }}</span>
        </li>
      </ul>
      <div class="r-promo__actions">
        <Button class="r-promo__main" variant="beta" size="xl" @click="store.openForm('invitation')">
          {{ t('Хочу в тест') }}
        </Button>
        <span class="r-promo__later" :class="{ 'r-promo__later--held': store.held }">
          <Button variant="plain" size="sm" :disabled="store.held" @click="store.decline">{{ t('Не сейчас') }}</Button>
        </span>
      </div>
      <p class="r-fine">
        <span v-for="note in footnotes" :key="note">{{ note }}</span>
      </p>
    </div>
  </Dialog>
</template>
