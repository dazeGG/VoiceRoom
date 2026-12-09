<script setup lang="ts">
import { Button, ControlGroup, FileDrop, IconButton, SettingsGroup, Tag } from '@voiceroom/ui-kit/components';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import { Copy, Pencil, Trash2, Upload } from '@lucide/vue';
import { iconSm } from '@voiceroom/ui-kit/icon-defaults';
import { t } from '@/shared/i18n';
import { computed, ref, watch, type UnwrapNestedRefs } from 'vue';
import type { AuthUser } from '@/api/auth';
import { AvatarCropDialog } from '@/shared/components/AvatarCropDialog';
import { ProfileCard, type ProfileCardPerson } from '@/shared/components/profile-card';
import { copyText } from '@/shared/utils/clipboard';
import { displayNameOf } from '@/shared/utils/display-name';
import type { useProfileDraft } from '../../model/use-profile-draft';
import type { ToastOptions } from '../../model/toasts.store';
import HatSettings from './HatSettings.vue';
import ProfileNameEditor from './ProfileNameEditor.vue';

// The profile is edited on the card others see: the avatar and its controls,
// the name behind a pencil, the login with a copy button.

const props = defineProps<{
  user: AuthUser | null;
  /** Kept by the settings dialog, so the edits survive a look at another tab. */
  draft: UnwrapNestedRefs<ReturnType<typeof useProfileDraft>>;
}>();
const myHats = useMyHatsStore();

/** The display name being edited; the draft above owns it. */
const name = defineModel<string>('name', { required: true });

const emit = defineEmits<{
  toast: [message: string, options?: ToastOptions];
}>();

const canSave = computed(() => props.draft.canSaveName(props.user));
const person = computed<ProfileCardPerson | null>(() => {
  const { user, draft } = props;
  if (draft.guestProfile) {
    return { ...draft.guestProfile, userId: null, login: '', avatarColorKey: '', presence: 'offline' };
  }
  if (!user) return null;
  return {
    userId: user.id,
    name: displayNameOf(user),
    login: user.login,
    avatarUrl: user.avatarUrl,
    avatarColorKey: user.avatarColorKey,
    avatarAccent: user.avatarAccent,
    createdAt: user.createdAt,
    hat: myHats.shownHat,
    heartHat: myHats.heartHat,
    presence: user.doNotDisturb ? 'dnd' : user.presenceStatus
  };
});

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

function onAvatarFile([selected]: File[]): void {
  if (!selected || props.draft.saving) return;
  const problem = props.draft.pickFile(selected);
  if (problem) emit('toast', problem);
}

// The card shows the new name, so a saved name needs no toast.
async function saveName(): Promise<boolean> {
  try {
    return await props.draft.saveName(props.user);
  } catch (error) {
    emit(
      'toast',
      !props.draft.guestProfile && error instanceof Error && error.message ? error.message : t('Не удалось сохранить')
    );
    return false;
  }
}

async function saveAvatar(blob: Blob, accent: string | null): Promise<void> {
  if ((await props.draft.saveAvatar(props.user, blob, accent)) && !props.draft.guestProfile)
    emit('toast', t('Изменения сохранены'));
}

async function removeAvatar(): Promise<void> {
  try {
    if ((await props.draft.saveAvatar(props.user, null)) && !props.draft.guestProfile)
      emit('toast', t('Изменения сохранены'));
  } catch (error) {
    emit('toast', error instanceof Error && error.message ? error.message : t('Не удалось сохранить'));
  }
}
</script>

<template>
  <div class="settings__profile">
    <SettingsGroup v-if="person" :heading="t('Так вас видят другие')">
      <FileDrop
        v-slot="{ choose }"
        variant="trigger"
        :input-label="t('Аватар')"
        accept="image/jpeg,image/png,image/webp"
        :validate-accept="false"
        @files="onAvatarFile"
      >
        <ProfileCard
          :person="person"
          relationship="self"
          size="lg"
          class="profile-card--preview"
          :avatar-label="t('Аватар профиля')"
          :on-avatar-click="choose"
        >
          <template #avatar-actions>
            <ControlGroup v-if="person.avatarUrl" variant="attached" :label="t('Аватар профиля')">
              <Button size="sm" variant="plain" :disabled="draft.saving" @click="choose">
                <template #icon><Pencil v-bind="iconSm" aria-hidden="true" /></template>
                {{ t('Сменить аватар') }}
              </Button>
              <IconButton
                :size="32"
                variant="danger-solid"
                :label="t('Удалить аватар')"
                :disabled="draft.saving"
                @click="removeAvatar"
              >
                <Trash2 aria-hidden="true" />
              </IconButton>
            </ControlGroup>
            <Button v-else size="sm" variant="outline" :disabled="draft.saving" @click="choose">
              <template #icon><Upload v-bind="iconSm" aria-hidden="true" /></template>
              {{ t('Загрузить аватар') }}
            </Button>
          </template>
          <template #name>
            <ProfileNameEditor
              v-model="name"
              :name="person.name"
              :user-id="person.userId"
              :dirty="name !== person.name"
              :can-save="canSave"
              :saving="draft.savingName"
              :on-save="saveName"
            />
          </template>
          <template v-if="draft.guestProfile" #handle>
            <Tag size="sm">{{ t('гость') }}</Tag>
          </template>
          <template v-if="user" #handle-actions>
            <IconButton :label="t('Скопировать логин')" :size="24" @click="copyLogin(user.login)">
              <Copy aria-hidden="true" />
            </IconButton>
            <span class="settings__profile-caption" role="status">{{ copyFeedback }}</span>
          </template>
        </ProfileCard>
      </FileDrop>
    </SettingsGroup>
    <HatSettings
      v-if="person && user && !draft.guestProfile"
      :name="person.name"
      :src="person.avatarUrl"
      :color-key="person.avatarColorKey"
    />
  </div>

  <AvatarCropDialog
    :open="draft.cropOpen"
    :file="draft.cropFile"
    :name="person?.name ?? ''"
    shape="circle"
    kind="user"
    :export-size="draft.guestProfile ? 128 : 256"
    :title="t('Аватар профиля')"
    :on-close="draft.cancelCrop"
    :on-save="saveAvatar"
  />
</template>
