<script setup lang="ts">
import { isOfficialAccount } from '@voiceroom/shared/official-account';
import { Button, Switch, SettingRow, SettingsGroup, Avatar, Callout } from '@voiceroom/ui-kit/components';
import { onBeforeUnmount, onMounted } from 'vue';
import { t } from '@/shared/i18n';
import { BellOff } from '@lucide/vue';
import type { OwnedRoom } from '@/api/auth';
import type { PublicUser } from '@/api/friends';
import { canInstallApp, installApp, isInstalledApp } from '@/platform/install-prompt';
import { watchNotificationPermission } from '@/platform/notification-permission';
import EmojiText from '@/shared/chat/EmojiText.vue';
import { declineInstall } from '@/shared/install-offer';
import { useNotificationPreferencesStore } from '@/shared/notifications/preferences.store';
import { iconSm } from '@voiceroom/ui-kit/icon-defaults';
import { displayNameOf } from '@/shared/utils/display-name';
import { useNotificationSettings } from '../../model/use-notification-settings';
import type { SettingsSupport } from '../../model/settings-support';
import type { ToastOptions } from '../../model/toasts.store';

const props = defineProps<{
  support: SettingsSupport;
  phone?: boolean;
  users: PublicUser[];
  rooms: OwnedRoom[];
}>();

const emit = defineEmits<{ toast: [message: string, options?: ToastOptions] }>();

const {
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
} = useNotificationSettings(props.support, (...args) => emit('toast', ...args));

const { syncNotificationPermission } = useNotificationPreferencesStore();
let stopWatchingPermission: (() => void) | undefined;
onMounted(() => {
  syncNotificationPermission();
  stopWatchingPermission = watchNotificationPermission(syncNotificationPermission);
});
onBeforeUnmount(() => stopWatchingPermission?.());

// Where a refused permission is given back: only the person can, outside the page.
function whereToAllowNotifications(): string {
  if (!/android/i.test(navigator.userAgent)) return t('Разрешите уведомления в настройках браузера');
  return isInstalledApp()
    ? t('Откройте настройки телефона, найдите VoiceRoom в приложениях и разрешите уведомления.')
    : t('Нажмите значок слева от адреса сайта, откройте «Разрешения» и разрешите уведомления.');
}

// Refusing the browser's dialog ends the automatic offer too.
async function install(): Promise<void> {
  if ((await installApp()) === 'dismissed') declineInstall();
}
</script>

<template>
  <div :class="phone ? 'phone-settings' : 'settings__sound'">
    <SettingsGroup
      v-if="pushNotifications.needsHomeScreen"
      :variant="phone ? 'card' : 'plain'"
      :heading="phone ? undefined : t('Системные уведомления')"
    >
      <SettingRow
        :label="t('Уведомления на iPhone и iPad')"
        :description="
          t(
            'Откройте VoiceRoom в Safari, нажмите «Поделиться» и выберите «На экран „Домой“». Запустите VoiceRoom с этого экрана, войдите и включите уведомления здесь.'
          )
        "
      />
    </SettingsGroup>

    <SettingsGroup v-if="canInstallApp()" :variant="phone ? 'card' : 'plain'">
      <SettingRow :label="t('Приложение на телефоне')">
        <template #control>
          <Button variant="primary" size="sm" @click="install">{{ t('Установить') }}</Button>
        </template>
      </SettingRow>
    </SettingsGroup>

    <Callout
      v-if="phone && notificationPreferences.browserPermission === 'denied'"
      tone="warning"
      :title="t('Уведомления запрещены браузером')"
      :text="whereToAllowNotifications()"
    />
    <SettingsGroup v-else-if="phone && showSystemNotifications" variant="card">
      <SettingRow
        :label="t('Уведомления на этом телефоне')"
        :description="
          pushNotifications.asking ? t('Ответьте на запрос браузера') : t('Приходят, даже когда VoiceRoom закрыт')
        "
      >
        <template #control>
          <Switch
            :model-value="browserNotificationsEnabled"
            v-bind="{ ariaLabel: t('Уведомления на этом телефоне') }"
            :disabled="pushNotifications.busy"
            @update:model-value="void toggleBrowserNotifications()"
          />
        </template>
      </SettingRow>
      <SettingRow
        :label="t('Показывать текст сообщений')"
        :description="t('Если выключить, на экране блокировки не видно, что вам написали')"
      >
        <template #control>
          <Switch
            :model-value="!notificationPreferences.privateNotifications"
            v-bind="{ ariaLabel: t('Показывать текст сообщений') }"
            :disabled="notificationSaving || !browserNotificationsEnabled"
            @update:model-value="void togglePrivateNotifications()"
          />
        </template>
      </SettingRow>
    </SettingsGroup>

    <SettingsGroup v-if="!phone && showSystemNotifications" :heading="t('Системные уведомления')">
      <!-- The desktop app keeps this switch in «Приложение». -->
      <SettingRow v-if="!(support.desktopApp && support.autostart)" :label="notificationToggleLabel">
        <template #description>
          <template v-if="!support.desktopApp">{{
            t('Сообщения и звонки приходят, даже когда вкладка закрыта.')
          }}</template>
          <template v-else-if="notificationPreferences.deliveryPermission === 'granted'">{{
            t('Включены для открытого приложения.')
          }}</template>
          <template v-else-if="notificationPreferences.browserPermission === 'denied'">{{
            t('Запрещены браузером — измените разрешение сайта.')
          }}</template>
          <template v-else>{{
            t('Нажмите переключатель, чтобы включить. Запрос выполняется только по вашему действию.')
          }}</template>

          <p v-if="pushNotifications.asking" class="settings__gate-hint" role="status">
            {{ t('Ответьте на запрос браузера') }}
          </p>
          <p
            v-if="pushNotifications.active && pushNotifications.localeSyncPending"
            class="settings__gate-hint"
            role="status"
          >
            {{ t('Язык приложения сохранён. Язык фоновых уведомлений обновится после синхронизации.') }}
          </p>
        </template>
        <template #control>
          <Switch
            :model-value="browserNotificationsEnabled"
            v-bind="{ ariaLabel: notificationToggleLabel }"
            :disabled="pushNotifications.busy"
            @update:model-value="void toggleBrowserNotifications()"
          />
        </template>
      </SettingRow>

      <SettingRow
        class="settings__notification-dependent"
        :class="{ 'settings__notification-dependent--disabled': !browserNotificationsEnabled }"
        :label="t('Приватный текст уведомлений')"
        :description="t('Скрывает текст сообщений в системных уведомлениях.')"
      >
        <template #control>
          <Switch
            :model-value="notificationPreferences.privateNotifications"
            v-bind="{ ariaLabel: t('Приватный текст уведомлений') }"
            :disabled="notificationSaving || !browserNotificationsEnabled"
            @update:model-value="void togglePrivateNotifications()"
          />
        </template>
      </SettingRow>
    </SettingsGroup>

    <component
      :is="phone ? 'div' : SettingsGroup"
      v-bind="
        phone ? {} : { heading: t('От кого получать'), description: t('Системные уведомления и звуковые сигналы.') }
      "
    >
      <div :class="phone ? 'phone-settings' : 'settings__notification-targets'">
        <SettingsGroup :variant="phone ? 'card' : 'plain'" :heading="phone ? t('Люди') : t('Пользователи')">
          <template v-if="users.length > 0">
            <SettingRow v-for="peer in users" :key="peer.id">
              <template #leading>
                <Avatar
                  :name="displayNameOf(peer)"
                  :src="peer.avatarUrl"
                  :color-key="peer.avatarColorKey"
                  :background="peer.avatarAccent || undefined"
                  :brand="isOfficialAccount(peer)"
                  :size="32"
                />
              </template>
              <template #title>
                <span class="settings__notification-title">
                  <EmojiText :text="displayNameOf(peer)" />
                  <span
                    v-if="notificationPreferences.mutedPeerIds.includes(peer.id)"
                    class="settings__notification-muted"
                    role="img"
                    :aria-label="t('Уведомления отключены')"
                    :title="t('Уведомления отключены')"
                  >
                    <BellOff v-bind="iconSm" aria-hidden="true" />
                  </span>
                </span>
              </template>
              <template #description>@{{ peer.login }}</template>
              <template #control>
                <Switch
                  :model-value="!notificationPreferences.mutedPeerIds.includes(peer.id)"
                  v-bind="{ ariaLabel: t('Получать уведомления от {p0}', { p0: displayNameOf(peer) }) }"
                  :disabled="Boolean(notificationTargetSaving)"
                  @update:model-value="void togglePeerNotifications(peer.id)"
                />
              </template>
            </SettingRow>
          </template>
          <div v-else class="settings__notification-empty">{{ t('Диалогов пока нет.') }}</div>
        </SettingsGroup>

        <SettingsGroup
          :variant="phone ? 'card' : 'plain'"
          :heading="t('Комнаты')"
          :description="phone ? t('Выключенные чаты приходят без уведомлений и звука.') : undefined"
        >
          <template v-if="rooms.length > 0">
            <SettingRow v-for="room in rooms" :key="room.roomId">
              <template #leading>
                <Avatar
                  :name="room.name?.trim() || room.roomId"
                  :src="room.avatarUrl"
                  shape="squircle"
                  background="var(--vr-surface-3)"
                  :size="32"
                />
              </template>
              <template #title>
                <span class="settings__notification-title">
                  <EmojiText :text="room.name?.trim() || t('Комната')" />
                  <span
                    v-if="notificationPreferences.mutedRoomIds.includes(room.roomId)"
                    class="settings__notification-muted"
                    role="img"
                    :aria-label="t('Уведомления отключены')"
                    :title="t('Уведомления отключены')"
                  >
                    <BellOff v-bind="iconSm" aria-hidden="true" />
                  </span>
                </span>
              </template>
              <template #description>{{ room.roomId }}</template>
              <template #control>
                <Switch
                  :model-value="!notificationPreferences.mutedRoomIds.includes(room.roomId)"
                  v-bind="{
                    ariaLabel: t('Получать уведомления комнаты {p0}', { p0: room.name?.trim() || room.roomId })
                  }"
                  :disabled="Boolean(notificationTargetSaving)"
                  @update:model-value="void toggleRoomNotifications(room.roomId)"
                />
              </template>
            </SettingRow>
          </template>
          <div v-else class="settings__notification-empty">{{ t('Сохранённых комнат пока нет.') }}</div>
        </SettingsGroup>
      </div>
    </component>
  </div>
</template>
