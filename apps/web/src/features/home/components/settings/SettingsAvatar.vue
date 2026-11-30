<script setup lang="ts">
import { Avatar, Button, ControlGroup, FileDrop, IconButton, Pressable, Tag } from '@voiceroom/ui-kit/components';
import { Copy, Pencil, Trash2, Upload, X } from '@lucide/vue';
import { iconSm } from '@voiceroom/ui-kit/icon-defaults';
import { ref, watch } from 'vue';
import { t } from '@/shared/i18n';
import EmojiText from '@/shared/chat/EmojiText.vue';
import { copyText } from '@/shared/utils/clipboard';

defineProps<{
  name: string;
  login?: string | undefined;
  src: string | null;
  colorKey?: string | undefined;
  background?: string | undefined;
  disabled?: boolean;
  guest?: boolean;
}>();
const emit = defineEmits<{ files: [File[]]; remove: [] }>();

const copyFeedback = ref('');
watch(copyFeedback, (message, _previous, onCleanup) => {
  if (!message) return;
  const timer = window.setTimeout(() => (copyFeedback.value = ''), 1800);
  onCleanup(() => window.clearTimeout(timer));
});

async function copyLogin(login: string): Promise<void> {
  try {
    await copyText(`@${login}`);
    copyFeedback.value = t('Скопировано');
  } catch {
    copyFeedback.value = t('Не удалось скопировать');
  }
}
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
          :title="src ? t('Сменить аватар') : t('Загрузить аватар')"
          :disabled="disabled"
          @click="choose"
        >
          <Avatar :name="name" :src="src" :color-key="colorKey" :background="background" :size="96" />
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
        <div class="settings__avatar-name-row">
          <h2 class="settings__avatar-name"><EmojiText :text="name" /></h2>
          <Tag v-if="guest" size="sm">{{ t('гость') }}</Tag>
        </div>
        <div v-if="login" class="settings__avatar-handle">
          <span class="settings__avatar-login">@{{ login }}</span>
          <IconButton :label="t('Скопировать логин')" :size="24" @click="copyLogin(login)">
            <Copy aria-hidden="true" />
          </IconButton>
          <span class="settings__profile-caption" role="status">{{ copyFeedback }}</span>
        </div>
        <p v-if="guest" class="settings__profile-caption">{{ t('Имя и аватар хранятся только в этом браузере.') }}</p>
      </div>
      <ControlGroup v-if="src" variant="attached" :label="t('Аватар профиля')">
        <Button size="sm" variant="plain" :disabled="disabled" @click="choose">
          <template #icon><Pencil v-bind="iconSm" aria-hidden="true" /></template>
          {{ t('Сменить аватар') }}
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
      <Button v-else size="sm" variant="outline" :disabled="disabled" @click="choose">
        <template #icon><Upload v-bind="iconSm" aria-hidden="true" /></template>
        {{ t('Загрузить аватар') }}
      </Button>
    </div>
  </FileDrop>
</template>
