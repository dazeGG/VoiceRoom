import { computed, ref } from 'vue';
import { t } from '@/shared/i18n';
import { useNotificationPreferencesStore } from '@/shared/notifications/preferences.store';
import { showBrowserNotification } from '@/shared/notifications/router';
import { usePushNotificationsStore } from './push-notifications.store';
import type { SettingsSupport } from './settings-support';
import type { ToastOptions } from './toasts.store';

export function useNotificationSettings(
  support: SettingsSupport,
  toast: (message: string, options?: ToastOptions) => void
) {
  const preferences = useNotificationPreferencesStore();
  const { notificationPreferences } = preferences;
  const pushNotifications = usePushNotificationsStore();

  const notificationSaving = ref(false);
  const notificationTargetSaving = ref('');

  const showSystemNotifications = computed(
    () => !support.mac && (support.desktopApp || (pushNotifications.supported && pushNotifications.serverEnabled))
  );
  const browserNotificationsEnabled = computed(() =>
    pushNotifications.supported
      ? pushNotifications.active
      : notificationPreferences.notificationsEnabled && notificationPreferences.deliveryPermission === 'granted'
  );
  const notificationToggleLabel = computed(() =>
    support.desktopApp ? t('Уведомления приложения') : t('Push этого браузера')
  );

  async function toggleBrowserNotifications(): Promise<void> {
    try {
      if (pushNotifications.supported) {
        await pushNotifications.setPushNotificationsEnabled(!pushNotifications.active);
        preferences.syncNotificationPermission();
        return;
      }
      if (browserNotificationsEnabled.value) {
        preferences.setNotificationsEnabled(false);
        return;
      }
      const permission = await preferences.requestNotificationsFromUiAction();
      if (permission === 'granted') {
        if (support.desktopApp) {
          void showBrowserNotification({
            body: t('VoiceRoom сможет показывать уведомления, пока приложение открыто.'),
            dedupeKey: `settings-notifications-enabled:${Date.now()}`,
            tag: 'settings-notifications-enabled',
            title: t('Уведомления VoiceRoom включены')
          });
        }
      } else if (permission === 'denied') toast(t('Разрешите уведомления в настройках браузера'));
      // `default`: the request was dismissed, which is no failure.
      else if (permission === 'unsupported') toast(t('Системные уведомления недоступны'));
    } catch {
      preferences.syncNotificationPermission();
      toast(t('Не удалось изменить push-уведомления'), { variant: 'error' });
    }
  }

  async function togglePrivateNotifications(): Promise<void> {
    if (notificationSaving.value) return;
    notificationSaving.value = true;
    try {
      await preferences.updatePrivateNotifications(!notificationPreferences.privateNotifications);
    } catch {
      toast(t('Не удалось сохранить настройки уведомлений'));
    } finally {
      notificationSaving.value = false;
    }
  }

  async function toggleTarget(key: string, save: () => Promise<unknown>, failureText: string): Promise<void> {
    if (notificationTargetSaving.value) return;
    notificationTargetSaving.value = key;
    try {
      await save();
    } catch {
      toast(failureText);
    } finally {
      notificationTargetSaving.value = '';
    }
  }

  function togglePeerNotifications(userId: string): Promise<void> {
    const muted = !notificationPreferences.mutedPeerIds.includes(userId);
    return toggleTarget(
      `user:${userId}`,
      () => preferences.updatePeerNotificationsMuted(userId, muted),
      t('Не удалось изменить уведомления пользователя')
    );
  }

  function toggleRoomNotifications(roomId: string): Promise<void> {
    const muted = !notificationPreferences.mutedRoomIds.includes(roomId);
    return toggleTarget(
      `room:${roomId}`,
      () => preferences.updateRoomNotificationsMuted(roomId, muted),
      t('Не удалось изменить уведомления комнаты')
    );
  }
  return {
    notificationPreferences,
    pushNotifications,
    notificationSaving,
    notificationTargetSaving,
    showSystemNotifications,
    browserNotificationsEnabled,
    notificationToggleLabel,
    toggleBrowserNotifications,
    togglePrivateNotifications,
    togglePeerNotifications,
    toggleRoomNotifications
  };
}
