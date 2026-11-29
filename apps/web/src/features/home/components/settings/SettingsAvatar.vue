<script setup lang="ts">
import { Avatar, Button, ControlGroup, FileDrop, IconButton, Pressable } from '@voiceroom/ui-kit/components';
import { Pencil, Trash2, Upload, X } from '@lucide/vue';
import { iconSm } from '@voiceroom/ui-kit/icon-defaults';
import { t } from '@/shared/i18n';
import EmojiText from '@/shared/chat/EmojiText.vue';

defineProps<{
  name: string;
  login?: string | undefined;
  src: string | null;
  colorKey?: string | undefined;
  background?: string | undefined;
  disabled?: boolean;
}>();
const emit = defineEmits<{ files: [File[]]; remove: [] }>();
</script>

<template>
  <FileDrop
    v-slot="{ choose }"
    variant="trigger"
    :input-label="t('Аватар')"
    accept="image/jpeg,image/png,image/webp"
    :validate-accept="false"
    @files="emit('files', $event)"
  >
    <div class="settings__avatar-control">
      <div class="settings__avatar-preview">
        <Pressable
          class="settings__avatar-edit"
          :aria-label="t('Аватар профиля')"
          :title="src ? t('Изменить аватар') : t('Загрузить аватар')"
          :disabled="disabled"
          @click="choose"
        >
          <Avatar :name="name" :src="src" :color-key="colorKey" :background="background" :size="56" />
          <span class="settings__avatar-overlay" aria-hidden="true"><Pencil v-bind="iconSm" /></span>
        </Pressable>
        <IconButton
          v-if="src"
          class="settings__avatar-remove"
          :label="t('Удалить фото')"
          :size="20"
          variant="danger-solid"
          :disabled="disabled"
          pill
          @click="emit('remove')"
        >
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div class="settings__avatar-identity">
        <EmojiText :text="name" />
        <span v-if="login" class="settings__avatar-login">@{{ login }}</span>
      </div>
      <ControlGroup v-if="src" variant="attached" class="settings__avatar-actions" :label="t('Аватар профиля')">
        <Button size="sm" variant="plain" :disabled="disabled" @click="choose">
          <template #icon><Pencil v-bind="iconSm" aria-hidden="true" /></template>
          {{ t('Изменить аватар') }}
        </Button>
        <IconButton
          :size="32"
          variant="danger-solid"
          :label="t('Удалить аватар')"
          :disabled="disabled"
          @click="emit('remove')"
        >
          <Trash2 aria-hidden="true" />
        </IconButton>
      </ControlGroup>
      <Button v-else class="settings__avatar-actions" size="sm" variant="outline" :disabled="disabled" @click="choose">
        <template #icon><Upload v-bind="iconSm" aria-hidden="true" /></template>
        {{ t('Загрузить аватар') }}
      </Button>
    </div>
  </FileDrop>
</template>
