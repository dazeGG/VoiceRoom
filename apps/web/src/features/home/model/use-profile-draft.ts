import { t } from '@/shared/i18n';
import { computed, ref } from 'vue';
import { deleteUserAvatar, updateDisplayName, uploadUserAvatar, type AuthUser } from '@/api/auth';
import { useSessionStore } from '@/features/auth/session.store';
import { syncLocalProfile } from '@voiceroom/call/engine';
import { displayNameOf } from '@/shared/utils/display-name';
import { cleanDisplayName } from '@/shared/utils/text';

const AVATAR_MAX_BYTES = 5 * 1024 * 1024;

export function avatarFileError(file: File): string | null {
  if (!file.type.startsWith('image/')) return t('Выберите изображение JPEG, PNG или WebP');
  if (file.size > AVATAR_MAX_BYTES) return t('Изображение должно быть меньше 5 МБ');
  return null;
}

export function useProfileDraft(user: AuthUser | null) {
  const name = ref(user ? displayNameOf(user) : '');
  /** The chosen file while the crop dialog is up. */
  const cropFile = ref<File | null>(null);
  const savingField = ref<'name' | 'avatar' | null>(null);

  const cropOpen = computed(() => cropFile.value !== null);
  const saving = computed(() => savingField.value !== null);
  const savingName = computed(() => savingField.value === 'name');

  /** Starts cropping `file`, or says why it cannot be an avatar. */
  const pickFile = (file: File): string | null => {
    const problem = avatarFileError(file);
    if (problem) return problem;
    cropFile.value = file;
    return null;
  };

  const cancelCrop = (): void => {
    cropFile.value = null;
  };

  function hasNameChange(current: AuthUser, next: string): boolean {
    return next !== cleanDisplayName(displayNameOf(current)) && next !== cleanDisplayName(current.displayName);
  }

  function canSaveName(current: AuthUser | null): boolean {
    return Boolean(current && !saving.value && hasNameChange(current, cleanDisplayName(name.value)));
  }

  // Both endpoints return a complete profile. Serialize writes so one response
  // cannot overwrite a field just saved by the other request.
  async function updateProfile(
    current: AuthUser | null,
    field: 'name' | 'avatar',
    request: () => Promise<AuthUser>,
    apply: (next: AuthUser) => void
  ): Promise<boolean> {
    const session = useSessionStore();
    const captured = session.context();
    if (saving.value || !current || captured.userId !== current.id) return false;
    savingField.value = field;
    try {
      const next = await request();
      if (!session.commitProfile(captured, next)) return false;
      apply(next);
      return true;
    } finally {
      savingField.value = null;
    }
  }

  async function saveName(current: AuthUser | null): Promise<boolean> {
    if (!canSaveName(current)) return false;
    const nextName = cleanDisplayName(name.value);
    return updateProfile(
      current,
      'name',
      () => updateDisplayName(nextName),
      (next) => {
        name.value = displayNameOf(next);
      }
    );
  }

  async function saveAvatar(current: AuthUser | null, blob: Blob | null): Promise<boolean> {
    return updateProfile(current, 'avatar', blob ? () => uploadUserAvatar(blob) : deleteUserAvatar, (next) => {
      syncLocalProfile(next);
      if (blob) cancelCrop();
    });
  }

  return {
    name,
    cropFile,
    saving,
    savingName,
    cropOpen,
    pickFile,
    cancelCrop,
    canSaveName,
    saveName,
    saveAvatar
  };
}
