<script setup lang="ts">
import { AlertDialog, Button, NavList, NavListGroup, NavListItem, Dialog } from '@voiceroom/ui-kit/components';
// The open settings. Mounted fresh on every opening, so each tab starts from
// what is saved; only the profile edits live here, so they survive a look at
// another tab before saving.
import { t } from '@/shared/i18n';
import { readDesktopRuntime } from '@/platform/desktop-system';
import {
  Bell,
  Keyboard,
  Lock,
  LogOut,
  MessageSquare,
  Mic,
  Monitor,
  Palette,
  ShieldCheck,
  Ticket,
  User
} from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, reactive, ref, useId, watch, type Component } from 'vue';
import type { AuthUser, OwnedRoom } from '@/api/auth';
import type { PublicUser } from '@/api/friends';
import LegalLinks from '@/shared/components/LegalLinks.vue';
import { useNotificationPreferencesStore } from '@/shared/notifications/preferences.store';
import { readStorage, writeStorage } from '@/shared/storage';
import { displayNameOf } from '@/shared/utils/display-name';
import { usePushNotificationsStore } from '../../model/push-notifications.store';
import { readSettingsSupport } from '../../model/settings-support';
import { useLeaveGuard } from '../../model/use-leave-guard';
import type { ToastOptions } from '../../model/toasts.store';
import { useProfileDraft } from '../../model/use-profile-draft';
import AccountSecuritySettings from '../AccountSecuritySettings.vue';
import DesktopAppCard from '../DesktopAppCard.vue';
import AppearanceSettings from './AppearanceSettings.vue';
import AppSettings from './AppSettings.vue';

import HotkeySettings from './HotkeySettings.vue';
import NotificationSettings from './NotificationSettings.vue';
import PrivacySettings from './PrivacySettings.vue';
import PromoCodeDialog from './PromoCodeDialog.vue';
import ProfileSettings from './ProfileSettings.vue';
import SoundSettings from './SoundSettings.vue';
import type { OverlayPreviewPerson, SettingsTab } from './types';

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
const PROMO_PRESS_COUNT = 10;
const PROMO_PRESS_WINDOW_MS = 3000;
const appNavId = useId();
const promoKey = props.user && !props.guest ? `voiceroom.promoEntry.${props.user.id}` : null;
const promoRevealed = ref(promoKey !== null && readStorage(promoKey) === '1');
const promoOpen = ref(false);
let promoPresses = 0;
let firstPromoPress = 0;
// The dialog remounts for another account, so the first user is the one.
const profile = reactive(useProfileDraft(props.user, props.guest));
// Who the overlay preview shows as the user: the account, or the guest's own name and picture.
const overlayPerson = computed<OverlayPreviewPerson>(() => {
  const { user } = props;
  if (user) {
    return { name: displayNameOf(user), avatarUrl: user.avatarUrl, avatarColorKey: user.avatarColorKey };
  }
  return {
    name: profile.guestProfile?.name ?? '',
    avatarUrl: profile.guestProfile?.avatarUrl ?? null,
    avatarColorKey: ''
  };
});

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

function resetOnOtherClick(event: MouseEvent): void {
  if (!event.composedPath().some((target) => target instanceof Element && target.id === appNavId)) promoPresses = 0;
}

// Closing the settings or going to another section asks before a draft is lost.
const { leaving, leave, answer } = useLeaveGuard();
// The section on screen; it follows the model once leaving the previous one is agreed.
const shown = ref(tab.value);
watch(tab, (next) => {
  if (next === shown.value) return;
  leave(
    () => (shown.value = next),
    () => (tab.value = shown.value)
  );
});

function selectTab(id: SettingsTab): void {
  tab.value = id;
  if (id !== 'app' || promoKey === null || promoRevealed.value) return;

  const now = performance.now();
  if (promoPresses === 0 || now - firstPromoPress > PROMO_PRESS_WINDOW_MS) {
    firstPromoPress = now;
    promoPresses = 0;
  }
  promoPresses += 1;
  if (promoPresses === PROMO_PRESS_COUNT) {
    promoRevealed.value = true;
    writeStorage(promoKey, '1');
    window.removeEventListener('click', resetOnOtherClick, true);
  }
}

onMounted(() => {
  if (promoKey !== null && !promoRevealed.value) window.addEventListener('click', resetOnOtherClick, true);
  if (props.guest) return;
  preferences.syncNotificationPermission();
  void push.syncPushNotificationState(props.user?.id ?? null);
});
onBeforeUnmount(() => window.removeEventListener('click', resetOnOtherClick, true));
</script>

<template>
  <!-- Escape, the click beside the card, focus and the stack of dialogs opened from here belong to Dialog. -->
  <Dialog
    open
    locked
    size="xxl"
    trim="flush"
    :title="t('Настройки')"
    :close-disabled="profile.saving"
    :on-close="() => leave(() => emit('close'))"
  >
    <div class="settings__body">
      <NavList responsive class="settings__nav" :label="t('Разделы настроек')">
        <NavListGroup class="settings__nav-main">
          <NavListItem
            v-for="item in visibleNavItems"
            :id="item.id === 'app' ? appNavId : undefined"
            :key="item.id"
            :label="item.label"
            :current="tab === item.id"
            @click="selectTab(item.id)"
          >
            <template #icon><component :is="item.icon" /></template>
          </NavListItem>
        </NavListGroup>
        <LegalLinks class="settings__nav-legal" compact new-tab />
        <NavListItem
          v-if="promoRevealed"
          class="settings__nav-promo"
          :label="t('Промокод')"
          aria-haspopup="dialog"
          @click="promoOpen = true"
        >
          <template #icon><Ticket /></template>
        </NavListItem>
        <Button
          v-if="!guest"
          class="settings__nav-developer"
          variant="highlight"
          size="sm"
          layout="start"
          wrap
          @click="leave(() => emit('writeDeveloper'))"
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
          v-if="shown === 'profile'"
          v-model:name="profile.name"
          :user="user"
          :draft="profile"
          @toast="toast"
        />
        <AccountSecuritySettings
          v-else-if="shown === 'security'"
          :login="user?.login ?? ''"
          :highlight-recovery-codes="securityHighlight === 'recovery-codes'"
          :highlight-password="securityHighlight === 'password'"
          @toast="toast"
        />
        <PrivacySettings v-else-if="shown === 'privacy'" />
        <SoundSettings
          v-else-if="shown === 'sound'"
          :guest="guest"
          :desktop-app="support.desktopApp"
          :native-voice-default-enabled="user?.nativeVoice?.defaultEnabled"
          @toast="toast"
        />
        <AppearanceSettings v-else-if="shown === 'appearance'" :guest="guest" @toast="toast" />
        <HotkeySettings
          v-else-if="shown === 'hotkeys' && support.desktopApp"
          :global-hotkeys="support.globalHotkeys"
          @toast="toast"
        />
        <template v-else-if="shown === 'app' && appTab">
          <AppSettings v-if="support.desktopApp" :support="support" :me="overlayPerson" @toast="toast" />
          <DesktopAppCard v-else :title="t('VoiceRoom для компьютера')" embedded />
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
    <!-- Inside the settings, so that custom CSS cannot restyle it either. -->
    <AlertDialog
      :open="leaving !== undefined"
      tone="danger"
      :title="t('Закрыть без сохранения?')"
      :description="t('Изменения в теме не сохранятся.')"
      :confirm-label="t('Закрыть')"
      :cancel-label="t('Остаться')"
      @confirm="answer(true)"
      @cancel="answer(false)"
    />
  </Dialog>
  <PromoCodeDialog v-if="promoOpen" @close="promoOpen = false" />
</template>
