<script setup lang="ts">
// The lists of a portrait phone: the current tab over the bottom bar, or the search screen.
import { AlertDialog, Avatar, BottomNav, BottomNavItem } from '@voiceroom/ui-kit/components';
import { AudioLines, MessageCircle, User, Users } from '@lucide/vue';
import { computed } from 'vue';
import type { InboxItem } from '@voiceroom/shared/contracts/notifications';
import type { PublicUser } from '@/api/friends';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import type { createNotificationInbox } from '@/shared/notifications/inbox';
import { displayNameOf } from '@/shared/utils/display-name';
import type { AuthUser, OwnedRoom, RecoveryCodesStatus } from '@/api/auth';
import { formatNumber, t } from '@/shared/i18n';
import type { ActiveVoice } from '../../model/active-voice';
import { useLobby } from '../../model/lobby-context';
import type { PhoneShell, PhoneTab } from '../../model/use-phone-shell';
import type { SecurityHighlight } from '../../model/use-account-prompts';
import type { ToastOptions } from '../../model/toasts.store';
import NotificationInbox from '../NotificationInbox.vue';
import HatSettings from '../settings/HatSettings.vue';
import PhoneAbout from './PhoneAbout.vue';
import PhoneProfile from './PhoneProfile.vue';
import PhoneSettings from './PhoneSettings.vue';
import PhoneSubScreen from './PhoneSubScreen.vue';
import PhoneAppearanceSettings from './settings/PhoneAppearanceSettings.vue';
import PhoneMicrophoneSettings from './settings/PhoneMicrophoneSettings.vue';
import PhoneNotificationSettings from './settings/PhoneNotificationSettings.vue';
import PhonePasswordSettings from './settings/PhonePasswordSettings.vue';
import PhonePrivacySettings from './settings/PhonePrivacySettings.vue';
import PhoneSecuritySettings from './settings/PhoneSecuritySettings.vue';
import PhoneSoundSettings from './settings/PhoneSoundSettings.vue';
import PhoneCallBar from './PhoneCallBar.vue';
import PhoneChats from './PhoneChats.vue';
import PhoneFriends from './PhoneFriends.vue';
import PhoneMe from './PhoneMe.vue';
import PhoneRooms from './PhoneRooms.vue';
import PhoneSearch from './PhoneSearch.vue';

const props = defineProps<{
  shell: PhoneShell;
  user: AuthUser;
  activeVoice: ActiveVoice | null;
  rooms: OwnedRoom[];
  adminUrl: string | null;
  adminBadge: number;
  unreadNotifications: number;
  recoveryCodesReminder: boolean;
  recoveryCodes?: RecoveryCodesStatus | undefined;
  settingsUsers: PublicUser[];
  securityHighlight: SecurityHighlight;
  inbox: ReturnType<typeof createNotificationInbox>;
  roomLabel: (roomId: string) => string;
  loggingOut: boolean;
}>();
const emit = defineEmits<{
  newChat: [];
  openRoom: [roomId: string];
  createRoom: [];
  joinCode: [code: string];
  roomsChanged: [];
  openRoomSettings: [roomId: string];
  openMention: [item: InboxItem];
  writeDeveloper: [];
  logout: [];
  openRecoveryCodes: [];
  snoozeRecoveryCodes: [];
  toast: [message: string, options?: ToastOptions];
}>();
const lobby = useLobby();
const hats = useMyHatsStore();
const { tab, searching, searchPeer, unreadChats, screens, openScreen, closeScreen, leaving, answerLeave } = props.shell;
const screen = computed(() => screens.value.at(-1));

function toast(...args: [message: string, options?: ToastOptions]): void {
  emit('toast', ...args);
}

function showMentions(): void {
  void props.inbox.load();
  openScreen('mentions');
}
const tabs: { id: PhoneTab; label: () => string; icon: typeof User }[] = [
  { id: 'chats', label: () => t('Чаты'), icon: MessageCircle },
  { id: 'rooms', label: () => t('Комнаты'), icon: AudioLines },
  { id: 'friends', label: () => t('Друзья'), icon: Users },
  { id: 'me', label: () => t('Вы'), icon: User }
];

function badge(id: PhoneTab): number {
  if (id === 'chats') return unreadChats.value;
  if (id === 'friends') return lobby.incomingRequestCount;
  return id === 'me' ? props.unreadNotifications : 0;
}

function badgeLabel(id: PhoneTab): string {
  const count = formatNumber(badge(id));
  if (id === 'friends') return t('Входящие заявки: {count}', { count });
  if (id === 'me') return t('{p0} непрочитанных', { p0: count });
  return t('Непрочитанные чаты: {count}', { count });
}
</script>

<template>
  <div class="phone-screen" data-vr-part="home">
    <template v-if="screen">
      <div class="phone-sub__screen" data-vr-locked>
        <PhoneSettings
          v-if="screen === 'settings'"
          :logging-out="loggingOut"
          :recovery-codes="recoveryCodes"
          @back="closeScreen"
          @open="openScreen"
          @logout="emit('logout')"
        />
        <PhoneProfile v-else-if="screen === 'profile'" :user="user" @back="closeScreen" @toast="toast" />
        <PhoneSubScreen v-else-if="screen === 'hats'" :title="t('Новогодняя шапка')" @back="closeScreen">
          <div class="phone-sub__content">
            <div class="phone-me__hero">
              <Avatar
                :name="displayNameOf(user)"
                :src="user.avatarUrl"
                :color-key="user.avatarColorKey"
                :background="user.avatarAccent || undefined"
                :hat="hats.shownHat"
                :size="96"
              />
            </div>
            <HatSettings phone :name="displayNameOf(user)" :src="user.avatarUrl" :color-key="user.avatarColorKey" />
          </div>
        </PhoneSubScreen>
        <PhoneSubScreen v-else-if="screen === 'mentions'" :title="t('Упоминания и ответы')" @back="closeScreen">
          <NotificationInbox phone :inbox="inbox" :room-label="roomLabel" @open="emit('openMention', $event)" />
        </PhoneSubScreen>
        <PhoneAbout v-else-if="screen === 'about'" :user-id="user.id" @back="closeScreen" />
        <PhoneNotificationSettings
          v-else-if="screen === 'notifications'"
          :users="settingsUsers"
          :rooms="rooms"
          @back="closeScreen"
          @toast="toast"
        />
        <PhoneAppearanceSettings v-else-if="screen === 'appearance'" @back="closeScreen" @toast="toast" />
        <PhoneSoundSettings v-else-if="screen === 'sound'" @back="closeScreen" @open="openScreen" @toast="toast" />
        <PhoneMicrophoneSettings v-else-if="screen === 'microphone'" @back="closeScreen" @toast="toast" />
        <PhonePrivacySettings v-else-if="screen === 'privacy'" @back="closeScreen" @toast="toast" />
        <PhoneSecuritySettings
          v-else-if="screen === 'security'"
          :login="user.login"
          :highlight="securityHighlight"
          @back="closeScreen"
          @open="openScreen"
          @toast="toast"
        />
        <PhonePasswordSettings
          v-else-if="screen === 'password'"
          :login="user.login"
          @back="closeScreen"
          @toast="toast"
        />
        <AlertDialog
          :open="leaving !== undefined"
          locked
          tone="danger"
          :title="t('Закрыть без сохранения?')"
          :description="t('Изменения в теме не сохранятся.')"
          :confirm-label="t('Закрыть')"
          :cancel-label="t('Остаться')"
          @confirm="answerLeave(true)"
          @cancel="answerLeave(false)"
        />
      </div>
    </template>
    <template v-else>
      <PhoneCallBar v-if="activeVoice" :voice="activeVoice" />
      <PhoneSearch v-if="searching" :peer="searchPeer" @close="searching = false" @open="searching = false" />
      <template v-else>
        <PhoneChats
          v-if="tab === 'chats'"
          :user="user"
          :active-voice="activeVoice"
          @new-chat="emit('newChat')"
          @search="shell.openSearch()"
          @toast="emit('toast', $event)"
        />
        <PhoneRooms
          v-else-if="tab === 'rooms'"
          :rooms="rooms"
          @open-room="emit('openRoom', $event)"
          @create-room="emit('createRoom')"
          @join-code="emit('joinCode', $event)"
          @rooms-changed="emit('roomsChanged')"
          @open-room-settings="emit('openRoomSettings', $event)"
          @toast="emit('toast', $event)"
        />
        <PhoneFriends v-else-if="tab === 'friends'" :user="user" @toast="emit('toast', $event)" />
        <PhoneMe
          v-else
          :user="user"
          :admin-url="adminUrl"
          :admin-badge="adminBadge"
          :unread-notifications="unreadNotifications"
          :recovery-codes-reminder="recoveryCodesReminder"
          @open="(name) => (name === 'mentions' ? showMentions() : openScreen(name))"
          @write-developer="emit('writeDeveloper')"
          @open-recovery-codes="emit('openRecoveryCodes')"
          @snooze-recovery-codes="emit('snoozeRecoveryCodes')"
          @toast="emit('toast', $event)"
        />
        <BottomNav :label="t('Разделы')">
          <BottomNavItem
            v-for="item in tabs"
            :key="item.id"
            :label="item.label()"
            :current="tab === item.id"
            :badge="badge(item.id)"
            :badge-label="badgeLabel(item.id)"
            @click="shell.selectTab(item.id)"
          >
            <template #icon><component :is="item.icon" /></template>
          </BottomNavItem>
        </BottomNav>
      </template>
    </template>
  </div>
</template>
