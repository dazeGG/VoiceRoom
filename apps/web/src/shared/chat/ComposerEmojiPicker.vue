<script setup lang="ts">
import { IconButton, Popover } from '@voiceroom/ui-kit/components';
import { t } from '@/shared/i18n';
import { Smile } from '@lucide/vue';
import { ref } from 'vue';
import type { PopoverContentState, PopoverTriggerState } from '@voiceroom/ui-kit/components';
import EmojiPickerPanel from './EmojiPickerPanel.vue';
import { useEmojiBrowsing, useFrequentEmoji } from './composer-emoji';

const { userId = '', disabled } = defineProps<{
  /** Empty for a guest, whose frequent list is the default and is not kept. */
  userId?: string;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  pick: [emoji: string];
  /** Called on open and then regularly while the panel stays open. */
  browse: [];
}>();

const open = ref(false);
const { frequentEmoji, record } = useFrequentEmoji(() => userId);

useEmojiBrowsing(
  () => open.value,
  () => emit('browse')
);

function choose(emoji: string, close: (restoreFocus?: boolean) => void): void {
  // Focus goes back to the composer, not to this button.
  close(false);
  emit('pick', emoji);
  record(emoji);
}
</script>

<template>
  <Popover
    v-model:open="open"
    placement="top-end"
    flip
    floating
    inset="flush"
    role="dialog"
    :aria-label="t('Выбор эмодзи')"
    root-class="composer-emoji-picker"
    panel-class="reaction-picker-panel"
  >
    <template #trigger="{ toggle, panelId }: PopoverTriggerState">
      <IconButton
        :disabled="disabled"
        :label="t('Добавить эмодзи')"
        aria-haspopup="dialog"
        :aria-expanded="open"
        :aria-controls="panelId"
        :size="32"
        @click="toggle"
      >
        <Smile aria-hidden="true" />
      </IconButton>
    </template>

    <template #content="{ close }: PopoverContentState">
      <EmojiPickerPanel
        :frequent-emoji="frequentEmoji"
        :search-label="t('Поиск эмодзи')"
        :sections-label="t('Разделы эмодзи')"
        :grid-label="t('Эмодзи')"
        :option-label="(emoji: string) => t('Эмодзи {p0}', { p0: emoji })"
        :tone-strip-label="t('Цвет кожи для этого эмодзи')"
        @pick="(emoji: string) => choose(emoji, close)"
      />
    </template>
  </Popover>
</template>
