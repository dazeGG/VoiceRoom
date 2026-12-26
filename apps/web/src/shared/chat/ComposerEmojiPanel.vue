<script setup lang="ts">
// The phone's emoji panel, shown under the composer in the keyboard's place.
import { t } from '@/shared/i18n';
import { useEmojiBrowsing, useFrequentEmoji } from './composer-emoji';
import EmojiPickerPanel from './EmojiPickerPanel.vue';

const { userId = '', height } = defineProps<{
  /** Empty for a guest, whose frequent list is the default and is not kept. */
  userId?: string;
  height: number;
}>();

const emit = defineEmits<{ pick: [emoji: string]; browse: [] }>();

const { frequentEmoji, record } = useFrequentEmoji(() => userId);
useEmojiBrowsing(
  () => true,
  () => emit('browse')
);

function choose(emoji: string): void {
  emit('pick', emoji);
  record(emoji);
}
</script>

<template>
  <div
    class="composer-emoji-panel"
    role="group"
    :aria-label="t('Выбор эмодзи')"
    :style="{ '--composer-panel-height': `${height}px` }"
  >
    <EmojiPickerPanel
      keep-focus
      :frequent-emoji="frequentEmoji"
      :search-label="t('Поиск эмодзи')"
      :sections-label="t('Разделы эмодзи')"
      :grid-label="t('Эмодзи')"
      :option-label="(emoji: string) => t('Эмодзи {p0}', { p0: emoji })"
      :tone-strip-label="t('Цвет кожи для этого эмодзи')"
      @pick="choose"
    />
  </div>
</template>
