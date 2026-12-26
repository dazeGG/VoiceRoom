import type { UnwrapNestedRefs } from 'vue';
import type { AuthUser } from '@/api/auth';
import { t } from '@/shared/i18n';
import type { useProfileDraft } from './use-profile-draft';
import type { ToastOptions } from './toasts.store';

export function useProfileActions(
  draft: UnwrapNestedRefs<ReturnType<typeof useProfileDraft>>,
  user: () => AuthUser | null,
  toast: (message: string, options?: ToastOptions) => void
) {
  function onAvatarFile([selected]: File[]): void {
    if (!selected || draft.saving) return;
    const problem = draft.pickFile(selected);
    if (problem) toast(problem);
  }

  // The card shows the new name, so a saved name needs no toast.
  async function saveName(): Promise<boolean> {
    try {
      return await draft.saveName(user());
    } catch (error) {
      toast(!draft.guestProfile && error instanceof Error && error.message ? error.message : t('Не удалось сохранить'));
      return false;
    }
  }

  async function saveAvatar(blob: Blob, accent: string | null): Promise<void> {
    if ((await draft.saveAvatar(user(), blob, accent)) && !draft.guestProfile) toast(t('Изменения сохранены'));
  }

  async function removeAvatar(): Promise<void> {
    try {
      if ((await draft.saveAvatar(user(), null)) && !draft.guestProfile) toast(t('Изменения сохранены'));
    } catch (error) {
      toast(error instanceof Error && error.message ? error.message : t('Не удалось сохранить'));
    }
  }
  return { onAvatarFile, saveName, saveAvatar, removeAvatar };
}
