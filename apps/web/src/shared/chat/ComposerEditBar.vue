<script setup lang="ts">
// The composer row that says an earlier message is being changed.
import { IconButton } from '@voiceroom/ui-kit/components';
import { Pencil, X } from '@lucide/vue';
import { iconSm } from '@voiceroom/ui-kit/icon-defaults';
import { t } from '@/shared/i18n';
import EmojiText from './EmojiText.vue';

defineProps<{ text: string }>();

const emit = defineEmits<{ cancel: [] }>();
</script>

<template>
  <div class="composer-edit">
    <Pencil v-bind="iconSm" aria-hidden="true" />
    <div class="composer-edit__text">
      <strong>{{ t('Изменение сообщения') }}</strong>
      <span><EmojiText :text="text" /></span>
    </div>
    <IconButton :label="t('Отменить изменение')" :size="44" @click="emit('cancel')">
      <X aria-hidden="true" />
    </IconButton>
  </div>
</template>
