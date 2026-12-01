<script setup lang="ts">
import { t } from '@/shared/i18n';
import { Paperclip } from '@lucide/vue';
import { iconLg } from '@voiceroom/ui-kit/icon-defaults';
</script>

<template>
  <div class="attachment-drop-overlay" role="status" aria-live="polite">
    <span class="attachment-drop-overlay__icon">
      <Paperclip v-bind="iconLg" aria-hidden="true" />
    </span>
    <strong class="attachment-drop-overlay__title">{{ t('Перетащите файлы сюда') }}</strong>
    <span class="attachment-drop-overlay__hint">{{ t('Файлы до 25 МБ') }}</span>
  </div>
</template>
