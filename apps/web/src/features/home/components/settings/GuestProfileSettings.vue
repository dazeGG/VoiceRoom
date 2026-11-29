<script setup lang="ts">
import { computed, ref } from 'vue';
import { SettingRow, SettingsGroup } from '@voiceroom/ui-kit/components';
import { getDisplayName, getRememberedGuestName, publishGuestAvatar, rememberGuestName } from '@voiceroom/call/engine';
import { t } from '@/shared/i18n';
import { cleanDisplayName } from '@/shared/utils/text';
import { AvatarCropDialog } from '@/shared/components/AvatarCropDialog';
import { useGuestAvatarStore, validGuestAvatar } from '@/shared/appearance/guest-avatar.store';
import { avatarFileError } from '../../model/use-profile-draft';
import SettingsAvatar from './SettingsAvatar.vue';
import SettingsName from './SettingsName.vue';

const emit = defineEmits<{ toast: [message: string] }>();
const avatar = useGuestAvatarStore();
const savedName = ref(getRememberedGuestName());
const currentName = getDisplayName();
const profileName = computed(() => savedName.value || currentName);
const name = ref(profileName.value);
const cleanName = computed(() => cleanDisplayName(name.value));
const savingName = ref(false);
const canSaveName = computed(
  () => Boolean(cleanName.value) && cleanName.value !== savedName.value && !savingName.value
);
const cropFile = ref<File | null>(null);

function pickAvatar([file]: File[]): void {
  if (!file) return;
  const problem = avatarFileError(file);
  if (problem) emit('toast', problem);
  else cropFile.value = file;
}

async function saveAvatar(blob: Blob, accent: string | null): Promise<void> {
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error(t('Не удалось сохранить')));
    };
    reader.onerror = () => reject(new Error(t('Не удалось сохранить')));
    reader.readAsDataURL(blob);
  });
  if (!validGuestAvatar(data)) throw new Error(t('Не удалось подготовить изображение'));
  avatar.setAvatar(data, accent);
  publishGuestAvatar(data, accent);
  cropFile.value = null;
}

function removeAvatar(): void {
  avatar.setAvatar('');
  publishGuestAvatar(null);
}

async function saveName(): Promise<void> {
  if (!canSaveName.value) return;
  const clean = cleanName.value;
  savingName.value = true;

  try {
    await rememberGuestName(clean);
    savedName.value = clean;
    name.value = clean;
    emit('toast', t('Имя сохранено'));
  } catch {
    emit('toast', t('Не удалось сохранить'));
  } finally {
    savingName.value = false;
  }
}
</script>

<template>
  <SettingsGroup>
    <SettingRow>
      <template #title>
        <SettingsAvatar :name="profileName" :src="avatar.avatar || null" @files="pickAvatar" @remove="removeAvatar" />
      </template>
    </SettingRow>
    <SettingRow>
      <template #title>
        <SettingsName v-model="name" :can-save="canSaveName" :saving="savingName" @save="saveName" />
      </template>
    </SettingRow>
  </SettingsGroup>
  <AvatarCropDialog
    :open="cropFile !== null"
    :file="cropFile"
    :name="profileName"
    shape="circle"
    kind="user"
    :export-size="128"
    :title="t('Аватар профиля')"
    :on-close="() => (cropFile = null)"
    :on-save="saveAvatar"
  />
</template>
