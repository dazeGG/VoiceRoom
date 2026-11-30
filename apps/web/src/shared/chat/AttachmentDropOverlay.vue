<script setup lang="ts">
import { t } from '@/shared/i18n';
import { ImagePlus, Paperclip } from '@lucide/vue';
import { iconLg } from '@voiceroom/ui-kit/icon-defaults';

defineProps<{ chatFiles?: boolean | undefined }>();
</script>

<template>
  <div class="attachment-drop-overlay" role="status" aria-live="polite">
    <span class="attachment-drop-overlay__icon">
      <component :is="chatFiles ? Paperclip : ImagePlus" v-bind="iconLg" aria-hidden="true" />
    </span>
    <strong class="attachment-drop-overlay__title">{{
      t(chatFiles ? 'Перетащите файлы сюда' : 'Перетащите фото сюда')
    }}</strong>
    <span class="attachment-drop-overlay__hint">{{ t(chatFiles ? 'Файлы до 25 МБ' : 'Изображения до 20 МБ') }}</span>
  </div>
</template>
