// The user's own name and presence status, as the sidebar and the phone's «Вы» tab show and change it.

import { computed, ref } from 'vue';
import type { AuthUser } from '@/api/auth';
import { t } from '@/shared/i18n';
import { useNotificationPreferencesStore } from '@/shared/notifications/preferences.store';
import { normalizePresenceStatus, type PresenceStatus } from '@/shared/presence';
import { displayNameOf } from '@/shared/utils/display-name';
import { useLobby } from './lobby-context';

export function useSelfStatus(user: () => AuthUser, toast: (message: string) => void) {
  const lobby = useLobby();
  const preferences = useNotificationPreferencesStore();
  const { notificationPreferences } = preferences;
  const selfName = computed(() => displayNameOf(user()));
  const selfPresence = computed(() =>
    normalizePresenceStatus(
      notificationPreferences.presenceStatus,
      notificationPreferences.doNotDisturb ? 'dnd' : 'online'
    )
  );
  const statusOptions = computed<ReadonlyArray<{ value: PresenceStatus; label: string; note?: string | undefined }>>(
    () => [
      { value: 'online', label: t('В сети') },
      {
        value: 'away',
        label: t('Отошёл'),
        note: lobby.automaticPresenceIdleAvailable ? t('Автоматически после 5 минут бездействия') : undefined
      },
      {
        value: 'dnd',
        label: t('Не беспокоить'),
        note: t('Уведомления и звуковые сигналы будут отключены')
      },
      { value: 'offline', label: t('Не в сети') }
    ]
  );
  const statusSaving = ref<PresenceStatus | null>(null);

  async function selectStatus(value: string | undefined, close: () => void): Promise<void> {
    const status = statusOptions.value.find((option) => option.value === value)?.value;
    if (!status || statusSaving.value) return;
    if (status === selfPresence.value && !notificationPreferences.presenceStatusAutomatic) {
      close();
      return;
    }
    statusSaving.value = status;
    try {
      await preferences.updatePresenceStatus(status);
      close();
    } catch {
      toast(t('Не удалось изменить статус'));
    } finally {
      statusSaving.value = null;
    }
  }

  return { selfName, selfPresence, statusOptions, statusSaving, selectStatus };
}
