import { t } from '@/shared/i18n';
import { computed, ref } from 'vue';
import { deleteUserAvatar, updateDisplayName, uploadUserAvatar, type AuthUser } from '@/api/auth';
import { useSessionStore } from '@/features/auth/session.store';
import {
  getDisplayName,
  getRememberedGuestName,
  publishGuestAvatar,
  rememberGuestName,
  syncLocalProfile
} from '@voiceroom/call/engine';
import { readGuestAvatarAccent, useGuestAvatarStore, validGuestAvatar } from '@/shared/appearance/guest-avatar.store';
import { displayNameOf } from '@/shared/utils/display-name';
import { cleanDisplayName } from '@/shared/utils/text';

const AVATAR_MAX_BYTES = 5 * 1024 * 1024;

function avatarFileError(file: File): string | null {
  if (!file.type.startsWith('image/')) return t('Выберите изображение JPEG, PNG или WebP');
  if (file.size > AVATAR_MAX_BYTES) return t('Изображение должно быть меньше 5 МБ');
  return null;
}

function readGuestAvatarData(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error(t('Не удалось сохранить')));
    };
    reader.onerror = () => reject(new Error(t('Не удалось сохранить')));
    reader.readAsDataURL(blob);
  });
}

export function useProfileDraft(user: AuthUser | null, guest = false) {
  const guestAvatar = guest ? useGuestAvatarStore() : null;
  const rememberedName = ref(guest ? getRememberedGuestName() : '');
  const initialGuestName = guest ? getDisplayName() : '';
  const guestProfile = computed(() =>
    guestAvatar
      ? {
          name: rememberedName.value || initialGuestName,
          avatarUrl: guestAvatar.avatar || null,
          avatarAccent: guestAvatar.avatar ? readGuestAvatarAccent() || null : null
        }
      : null
  );
  const name = ref(guestProfile.value?.name ?? (user ? displayNameOf(user) : ''));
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
    if (saving.value) return false;
    const next = cleanDisplayName(name.value);
    if (guest) return Boolean(next) && next !== rememberedName.value;
    return Boolean(current && hasNameChange(current, next));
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
    if (guest) {
      savingField.value = 'name';
      try {
        await rememberGuestName(nextName);
        rememberedName.value = nextName;
        name.value = nextName;
        return true;
      } finally {
        savingField.value = null;
      }
    }

    return updateProfile(
      current,
      'name',
      () => updateDisplayName(nextName),
      (next) => {
        name.value = displayNameOf(next);
      }
    );
  }

  async function saveAvatar(
    current: AuthUser | null,
    blob: Blob | null,
    accent: string | null = null
  ): Promise<boolean> {
    if (guestAvatar) {
      const data = blob ? await readGuestAvatarData(blob) : null;
      if (data !== null && !validGuestAvatar(data)) throw new Error(t('Не удалось подготовить изображение'));
      guestAvatar.setAvatar(data ?? '', accent);
      publishGuestAvatar(data, accent);
      if (blob) cancelCrop();
      return true;
    }

    return updateProfile(current, 'avatar', blob ? () => uploadUserAvatar(blob) : deleteUserAvatar, (next) => {
      syncLocalProfile(next);
      if (blob) cancelCrop();
    });
  }

  return {
    name,
    guestProfile,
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
