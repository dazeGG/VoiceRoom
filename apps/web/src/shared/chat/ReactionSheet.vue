<script setup lang="ts">
// The full emoji picker of a phone message menu, as a bottom sheet.
import { Dialog } from '@voiceroom/ui-kit/components';
import { t } from '@/shared/i18n';
import EmojiPickerPanel from './EmojiPickerPanel.vue';

defineProps<{ frequentEmoji: string[] }>();
const emit = defineEmits<{ pick: [emoji: string]; close: [] }>();
</script>

<template>
  <Dialog open layout="sheet" trim="bare" :closable="false" :title="t('Выбор реакции')" :on-close="() => emit('close')">
    <EmojiPickerPanel :frequent-emoji="frequentEmoji" @pick="(emoji: string) => emit('pick', emoji)" />
  </Dialog>
</template>
