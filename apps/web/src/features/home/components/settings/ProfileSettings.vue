<script setup lang="ts">
import { SettingRow, SettingsGroup } from '@voiceroom/ui-kit/components';
import { t } from '@/shared/i18n';
import { computed, type UnwrapNestedRefs } from 'vue';
import type { AuthUser } from '@/api/auth';
import { AvatarCropDialog } from '@/shared/components/AvatarCropDialog';
import { displayNameOf } from '@/shared/utils/display-name';
import type { useProfileDraft } from '../../model/use-profile-draft';
import type { ToastOptions } from '../../model/toasts.store';
import SettingsAvatar from './SettingsAvatar.vue';
import SettingsName from './SettingsName.vue';

const props = defineProps<{
  user: AuthUser | null;
  /** Kept by the settings dialog, so the edits survive a look at another tab. */
  draft: UnwrapNestedRefs<ReturnType<typeof useProfileDraft>>;
}>();

/** The display name being edited; the draft above owns it. */
const name = defineModel<string>('name', { required: true });

const emit = defineEmits<{
  toast: [message: string, options?: ToastOptions];
}>();

const label = computed(() => (props.user ? displayNameOf(props.user) : ''));
const canSave = computed(() => props.draft.canSaveName(props.user));

function onAvatarFile([selected]: File[]): void {
  if (!selected || props.draft.saving) return;
  const problem = props.draft.pickFile(selected);
  if (problem) emit('toast', problem);
}

async function saveName(): Promise<void> {
  try {
    if (await props.draft.saveName(props.user)) emit('toast', t('Имя сохранено'));
  } catch (error) {
    emit('toast', error instanceof Error && error.message ? error.message : t('Не удалось сохранить'));
  }
}

async function saveAvatar(blob: Blob): Promise<void> {
  if (await props.draft.saveAvatar(props.user, blob)) emit('toast', t('Изменения сохранены'));
}

async function removeAvatar(): Promise<void> {
  try {
    if (await props.draft.saveAvatar(props.user, null)) emit('toast', t('Изменения сохранены'));
  } catch (error) {
    emit('toast', error instanceof Error && error.message ? error.message : t('Не удалось сохранить'));
  }
}
</script>

<template>
  <SettingsGroup>
    <SettingRow>
      <template #title>
        <SettingsAvatar
          :name="label"
          :login="user?.login"
          :src="user?.avatarUrl || null"
          :color-key="user?.avatarColorKey"
          :background="user?.avatarAccent || undefined"
          :disabled="draft.saving"
          @files="onAvatarFile"
          @remove="removeAvatar"
        />
      </template>
    </SettingRow>
    <SettingRow>
      <template #title>
        <SettingsName v-model="name" :can-save="canSave" :saving="draft.savingName" @save="saveName" />
      </template>
    </SettingRow>
  </SettingsGroup>

  <AvatarCropDialog
    :open="draft.cropOpen"
    :file="draft.cropFile"
    :name="label"
    shape="circle"
    kind="user"
    :title="t('Аватар профиля')"
    :on-close="draft.cancelCrop"
    :on-save="saveAvatar"
  />
</template>
