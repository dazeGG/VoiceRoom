<script setup lang="ts">
import {
  Avatar,
  Button,
  Dialog,
  Field,
  FileDrop,
  SettingRow,
  SettingsGroup,
  TextField
} from '@voiceroom/ui-kit/components';
import { isReservedName } from '@voiceroom/shared/validation';
import { Camera, Image, Trash2 } from '@lucide/vue';
import { computed, reactive, ref } from 'vue';
import type { AuthUser } from '@/api/auth';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import { AvatarCropDialog } from '@/shared/components/AvatarCropDialog';
import { t } from '@/shared/i18n';
import { cleanDisplayName } from '@/shared/utils/text';
import type { ToastOptions } from '../../model/toasts.store';
import { useProfileActions } from '../../model/use-profile-actions';
import { useProfileDraft } from '../../model/use-profile-draft';
import PhoneSubScreen from './PhoneSubScreen.vue';

const props = defineProps<{ user: AuthUser }>();
const emit = defineEmits<{ back: []; toast: [message: string, options?: ToastOptions] }>();
const hats = useMyHatsStore();
const draft = reactive(useProfileDraft(props.user));
const photo = ref(false);
const name = computed(() => cleanDisplayName(draft.name));
const nameError = computed(() =>
  isReservedName(name.value) && name.value !== props.user.displayName
    ? t('Это имя зарезервировано за VoiceRoom')
    : undefined
);
const canSave = computed(() => Boolean(name.value) && !nameError.value && draft.canSaveName(props.user));
const { onAvatarFile, saveName, saveAvatar, removeAvatar } = useProfileActions(
  draft,
  () => props.user,
  (...args) => emit('toast', ...args)
);

function pick(files: File[]): void {
  photo.value = false;
  onAvatarFile(files);
}

async function submitName(): Promise<void> {
  if (canSave.value && (await saveName())) emit('toast', t('Имя сохранено'));
}

function clearPhoto(): void {
  photo.value = false;
  void removeAvatar();
}
</script>

<template>
  <PhoneSubScreen :title="t('Профиль')" @back="emit('back')">
    <div class="phone-sub__content">
      <div class="phone-me__hero">
        <Avatar
          :name="draft.name"
          :src="user.avatarUrl"
          :color-key="user.avatarColorKey"
          :background="user.avatarAccent || undefined"
          :hat="hats.shownHat"
          :size="104"
        />
        <Button size="lg" variant="outline" aria-haspopup="dialog" :disabled="draft.saving" @click="photo = true">
          <template #icon><Camera aria-hidden="true" /></template>
          {{ t('Сменить фото') }}
        </Button>
      </div>
      <form class="phone-sub__content" @submit.prevent="submitName">
        <Field v-slot="control" :label="t('Имя')" :error="nameError">
          <TextField v-bind="control" v-model="draft.name" size="lg" :maxlength="40" autocomplete="nickname" />
        </Field>
        <Button variant="primary" size="lg" type="submit" :disabled="!canSave" :busy="draft.savingName">
          {{ t('Сохранить') }}
        </Button>
      </form>
      <SettingsGroup variant="card">
        <SettingRow
          :label="t('Логин')"
          :value="'@' + user.login"
          :description="t('По нему вас находят. Изменить нельзя.')"
        />
      </SettingsGroup>
    </div>

    <Dialog :open="photo" layout="sheet" :title="t('Сменить фото')" :on-close="() => (photo = false)">
      <FileDrop
        v-slot="{ choose }"
        class="phone-sub__actions"
        variant="trigger"
        :input-label="t('Выбрать из галереи')"
        accept="image/*"
        :validate-accept="false"
        @files="pick"
      >
        <Button size="lg" variant="plain" layout="start" fill @click="choose">
          <template #icon><Image aria-hidden="true" /></template>
          {{ t('Выбрать из галереи') }}
        </Button>
      </FileDrop>
      <FileDrop
        v-slot="{ choose }"
        class="phone-sub__actions"
        variant="trigger"
        :input-label="t('Сделать фото')"
        accept="image/*"
        capture="user"
        :validate-accept="false"
        @files="pick"
      >
        <Button size="lg" variant="plain" layout="start" fill @click="choose">
          <template #icon><Camera aria-hidden="true" /></template>
          {{ t('Сделать фото') }}
        </Button>
      </FileDrop>
      <Button v-if="user.avatarUrl" size="lg" variant="danger-ghost" layout="start" fill @click="clearPhoto">
        <template #icon><Trash2 aria-hidden="true" /></template>
        {{ t('Удалить фото') }}
      </Button>
    </Dialog>
    <AvatarCropDialog
      :open="draft.cropOpen"
      :file="draft.cropFile"
      :name="draft.name"
      shape="circle"
      kind="user"
      :export-size="256"
      :title="t('Аватар профиля')"
      :on-close="draft.cancelCrop"
      :on-save="saveAvatar"
    />
  </PhoneSubScreen>
</template>
