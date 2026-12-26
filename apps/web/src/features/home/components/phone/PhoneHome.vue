<script setup lang="ts">
// The lists of a portrait phone: the current tab over the bottom bar, or the search screen.
import { BottomNav, BottomNavItem } from '@voiceroom/ui-kit/components';
import { AudioLines, MessageCircle, User, Users } from '@lucide/vue';
import type { AuthUser, OwnedRoom } from '@/api/auth';
import { formatNumber, t } from '@/shared/i18n';
import type { ActiveVoice } from '../../model/active-voice';
import { useLobby } from '../../model/lobby-context';
import type { PhoneShell, PhoneTab } from '../../model/use-phone-shell';
import type { SettingsTab } from '../settings/types';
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
}>();
const emit = defineEmits<{
  newChat: [];
  openRoom: [roomId: string];
  createRoom: [];
  joinCode: [code: string];
  roomsChanged: [];
  openRoomSettings: [roomId: string];
  openSettings: [tab: SettingsTab];
  openNotifications: [];
  openRecoveryCodes: [];
  snoozeRecoveryCodes: [];
  toast: [message: string];
}>();
const lobby = useLobby();
const { tab, searching, searchPeer, unreadChats } = props.shell;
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
        @open-settings="emit('openSettings', $event)"
        @open-notifications="emit('openNotifications')"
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
  </div>
</template>
