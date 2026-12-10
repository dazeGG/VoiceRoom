<script setup lang="ts">
import { Button, NavList, NavListGroup, NavListItem, Dialog } from '@voiceroom/ui-kit/components';
// The open settings. Mounted fresh on every opening, so each tab starts from
// what is saved; only the profile edits live here, so they survive a look at
// another tab before saving.
import { t } from '@/shared/i18n';
import { readDesktopRuntime } from '@/platform/desktop-system';
import { Bell, Keyboard, Lock, LogOut, MessageSquare, Mic, Monitor, Palette, ShieldCheck, User } from '@lucide/vue';
import { computed, onMounted, reactive, type Component } from 'vue';
import type { AuthUser, OwnedRoom } from '@/api/auth';
import type { PublicUser } from '@/api/friends';
import LegalLinks from '@/shared/components/LegalLinks.vue';
import { useNotificationPreferencesStore } from '@/shared/notifications/preferences.store';
import { usePushNotificationsStore } from '../../model/push-notifications.store';
import { readSettingsSupport } from '../../model/settings-support';
import type { ToastOptions } from '../../model/toasts.store';
import { useProfileDraft } from '../../model/use-profile-draft';
import AccountSecuritySettings from '../AccountSecuritySettings.vue';
import DesktopAppCard from '../DesktopAppCard.vue';
import AppearanceSettings from './AppearanceSettings.vue';
import AppSettings from './AppSettings.vue';
import HotkeySettings from './HotkeySettings.vue';
import NotificationSettings from './NotificationSettings.vue';
import PrivacySettings from './PrivacySettings.vue';
import PromoCodeEntry from './PromoCodeEntry.vue';
import ProfileSettings from './ProfileSettings.vue';
import SoundSettings from './SoundSettings.vue';
import type { SettingsTab } from './types';

const props = defineProps<{
  user: AuthUser | null;
  notificationUsers: PublicUser[];
  notificationRooms: OwnedRoom[];
  loggingOut: boolean;
  securityHighlight: 'recovery-codes' | 'password' | null;
  guest?: boolean;
}>();

const tab = defineModel<SettingsTab>('tab', { default: 'profile' });

const emit = defineEmits<{
  close: [];
  toast: [message: string, options?: ToastOptions];
  logout: [];
  writeDeveloper: [];
}>();

const support = readSettingsSupport();
// On the web the tab offers the desktop builds; in the app, its own settings.
const appTab =
  !support.desktopApp || support.autostart || support.overlay || Boolean(readDesktopRuntime()?.version || props.user);
const promoEntry = computed(() => Boolean(props.user && !props.guest));
const webBuildVersion = import.meta.env.VITE_APP_VERSION;
// The dialog remounts for another account, so the first user is the one.
const profile = reactive(useProfileDraft(props.user, props.guest));

const navItems: { id: SettingsTab; label: string; icon: Component }[] = [
  {
    id: 'profile',
    get label() {
      return t('Профиль');
    },
    icon: User
  },
  {
    id: 'security',
    get label() {
      return t('Безопасность');
    },
    icon: ShieldCheck
  },
  {
    id: 'privacy',
    get label() {
      return t('Конфиденциальность');
    },
    icon: Lock
  },
  {
    id: 'sound',
    get label() {
      return t('Звук');
    },
    icon: Mic
  },
  {
    id: 'notifications',
    get label() {
      return t('Уведомления');
    },
    icon: Bell
  },
  {
    id: 'appearance',
    get label() {
      return t('Внешний вид');
    },
    icon: Palette
  },
  ...(support.desktopApp
    ? [
        {
          id: 'hotkeys' as const,
          get label() {
            return t('Горячие клавиши');
          },
          icon: Keyboard
        }
      ]
    : []),
  ...(appTab
    ? [
        {
          id: 'app' as const,
          get label() {
            return t('Приложение');
          },
          icon: Monitor
        }
      ]
    : [])
];

const preferences = useNotificationPreferencesStore();
const push = usePushNotificationsStore();
const guestTabs: SettingsTab[] = ['profile', 'sound', 'appearance'];
const visibleNavItems = computed(() => (props.guest ? navItems.filter(({ id }) => guestTabs.includes(id)) : navItems));

const toast = (...args: [message: string, options?: ToastOptions]): void => emit('toast', ...args);

onMounted(() => {
  if (props.guest) return;
  preferences.syncNotificationPermission();
  void push.syncPushNotificationState(props.user?.id ?? null);
});
</script>

<template>
  <!-- Escape, the click beside the card, focus and the stack of dialogs opened from here belong to Dialog. -->
  <Dialog
    open
    size="xxl"
    trim="flush"
    :title="t('Настройки')"
    :close-disabled="profile.saving"
    :on-close="() => emit('close')"
  >
    <div class="settings__body">
      <NavList responsive class="settings__nav" :label="t('Разделы настроек')">
        <NavListGroup class="settings__nav-main">
          <NavListItem
            v-for="item in visibleNavItems"
            :key="item.id"
            :label="item.label"
            :current="tab === item.id"
            @click="tab = item.id"
          >
            <template #icon><component :is="item.icon" /></template>
          </NavListItem>
        </NavListGroup>
        <LegalLinks class="settings__nav-legal" compact new-tab />
        <Button
          v-if="!guest"
          class="settings__nav-developer"
          variant="highlight"
          size="sm"
          layout="start"
          wrap
          @click="emit('writeDeveloper')"
        >
          <template #icon><MessageSquare aria-hidden="true" /></template>
          {{ t('Написать разработчику') }}
        </Button>
        <NavListItem
          v-if="!guest"
          class="settings__nav-logout"
          tone="danger"
          :label="loggingOut ? t('Выходим…') : t('Выйти из аккаунта')"
          :disabled="loggingOut"
          @click="emit('logout')"
        >
          <template #icon><LogOut /></template>
        </NavListItem>
      </NavList>

      <div class="settings__content">
        <ProfileSettings
          v-if="tab === 'profile'"
          v-model:name="profile.name"
          :user="user"
          :draft="profile"
          @toast="toast"
        />
        <AccountSecuritySettings
          v-else-if="tab === 'security'"
          :login="user?.login ?? ''"
          :highlight-recovery-codes="securityHighlight === 'recovery-codes'"
          :highlight-password="securityHighlight === 'password'"
          @toast="toast"
        />
        <PrivacySettings v-else-if="tab === 'privacy'" />
        <SoundSettings
          v-else-if="tab === 'sound'"
          :guest="guest"
          :desktop-app="support.desktopApp"
          :native-voice-default-enabled="user?.nativeVoice?.defaultEnabled"
          @toast="toast"
        />
        <AppearanceSettings v-else-if="tab === 'appearance'" :guest="guest" />
        <HotkeySettings
          v-else-if="tab === 'hotkeys' && support.desktopApp"
          :global-hotkeys="support.globalHotkeys"
          @toast="toast"
        />
        <template v-else-if="tab === 'app' && appTab">
          <AppSettings v-if="support.desktopApp" :support="support" :promo-entry="promoEntry" @toast="toast" />
          <template v-else>
            <DesktopAppCard :title="t('VoiceRoom для компьютера')" embedded />
            <PromoCodeEntry v-if="promoEntry" :label="t('Сборка {version}', { version: webBuildVersion })" />
          </template>
        </template>
        <NotificationSettings
          v-else
          :support="support"
          :users="notificationUsers"
          :rooms="notificationRooms"
          @toast="toast"
        />
      </div>
    </div>
  </Dialog>
</template>
