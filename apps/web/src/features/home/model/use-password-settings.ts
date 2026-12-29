import { computed, ref } from 'vue';
import { changePassword } from '@/api/auth';
import { isValidPassword, PASSWORD_MIN_LENGTH } from '@/features/auth/account';
import { useSessionStore } from '@/features/auth/session.store';
import { t } from '@/shared/i18n';
import { securityErrorMessage } from './account-security';
import type { ToastOptions } from './toasts.store';

export function usePasswordSettings(toast: (message: string, options?: ToastOptions) => void) {
  const { expectSessionEnd, clearSession } = useSessionStore();

  const currentPassword = ref('');
  const newPassword = ref('');
  const newPasswordConfirm = ref('');
  const changingPassword = ref(false);

  const validation = computed(() => {
    if (!currentPassword.value) return t('Введите текущий пароль');
    if (!isValidPassword(newPassword.value))
      return t('Новый пароль: минимум {p0} символов', { p0: PASSWORD_MIN_LENGTH });
    // The recovery codes go with the old password.
    if (newPassword.value !== newPasswordConfirm.value) return t('Пароли не совпадают');
    return '';
  });
  const valid = computed(() => !validation.value);

  async function submitPasswordChange(): Promise<void> {
    if (changingPassword.value) return;
    if (validation.value) {
      toast(validation.value);
      return;
    }
    changingPassword.value = true;
    // The server ends every session of the account, this one included.
    expectSessionEnd();
    try {
      await changePassword(currentPassword.value, newPassword.value);
      currentPassword.value = '';
      newPassword.value = '';
      newPasswordConfirm.value = '';
      clearSession();
      toast(t('Пароль изменён, войдите снова'));
    } catch (error) {
      expectSessionEnd(false);
      toast(securityErrorMessage(error, t('Не удалось сменить пароль')), { variant: 'error' });
    } finally {
      changingPassword.value = false;
    }
  }
  return { currentPassword, newPassword, newPasswordConfirm, changingPassword, valid, submitPasswordChange };
}
