<script setup lang="ts">
import { isOfficialAccount } from '@voiceroom/shared/official-account';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import { Avatar, Badge, Garland, IconButton, MascotIcon } from '@voiceroom/ui-kit/components';
import { Users } from '@lucide/vue';
import { isLocalSpeaking } from '@voiceroom/call/engine';
import { computed } from 'vue';
import type { AuthUser } from '@/api/auth';
import { useFriendCallStore } from '@/features/friend-call/friend-call.store';
import { formatNumber, t } from '@/shared/i18n';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import { useNotificationPreferencesStore } from '@/shared/notifications/preferences.store';
import { effectivePresenceStatus } from '@/shared/presence';
import { displayNameOf } from '@/shared/utils/display-name';
import type { ActiveVoice } from '../../model/active-voice';
import { useLobby } from '../../model/lobby-context';
import VoiceCallWidget from './VoiceCallWidget.vue';
import SupportShortcut from './SupportShortcut.vue';

defineProps<{ user: AuthUser; activeVoice: ActiveVoice | null; festiveHeader?: boolean }>();
const emit = defineEmits<{ openPeople: [] }>();
const lobby = useLobby();
const calls = useFriendCallStore();
const preferences = useNotificationPreferencesStore();
const myHats = useMyHatsStore();
const appearance = useAppearanceStore();
const chats = computed(() =>
  lobby.conversations.map(({ peer, unreadCount, muted, isFriend }) => ({
    peer,
    unreadCount,
    muted: preferences.notificationPreferences.loaded ? preferences.isPeerNotificationsMuted(peer.id) : muted,
    missedCount: calls.missedForPeer(peer.id)?.count ?? 0,
    presence: effectivePresenceStatus(isFriend && lobby.isFriendOnline(peer.id), peer.presenceStatus, peer.doNotDisturb)
  }))
);
</script>

<template>
  <div class="sidebar-rail">
    <div class="sidebar-rail__brand">
      <MascotIcon v-if="appearance.festiveDecor" variant="still" festive :size="24" />
      <span v-else class="sidebar__brand-mark"></span>
    </div>
    <Garland v-if="festiveHeader" class="sidebar-rail__garland" />
    <IconButton
      :label="t('Друзья')"
      :aria-description="
        lobby.incomingRequestCount > 0
          ? t('Входящие заявки: {count}', { count: formatNumber(lobby.incomingRequestCount) })
          : undefined
      "
      :size="40"
      :aria-current="lobby.mode === 'friends' && lobby.view === 'people' ? 'page' : undefined"
      @click="emit('openPeople')"
    >
      <Users aria-hidden="true" />
      <Badge v-if="lobby.incomingRequestCount > 0" class="sidebar-rail__badge" variant="dot" ring />
    </IconButton>
    <div class="sidebar-rail__chats">
      <IconButton
        v-for="{ peer, unreadCount, muted, missedCount, presence } in chats"
        :key="peer.id"
        :label="displayNameOf(peer)"
        :size="40"
        :aria-current="
          lobby.mode === 'friends' && lobby.view === 'dm' && lobby.selectedFriendId === peer.id ? 'true' : undefined
        "
        @click="lobby.openDm(peer.id)"
      >
        <Avatar
          :name="displayNameOf(peer)"
          :src="peer.avatarUrl"
          :color-key="peer.avatarColorKey"
          :background="peer.avatarAccent"
          :brand="isOfficialAccount(peer)"
          :hat="peer.hat"
          :online="presence === 'online'"
          :afk="presence === 'away'"
          :dnd="presence === 'dnd'"
          :size="32"
          :show-dot="!isOfficialAccount(peer)"
          ring="var(--vr-surface)"
        />
        <Badge
          v-if="missedCount > 0 || unreadCount > 0"
          class="sidebar-rail__badge"
          :tone="missedCount > 0 ? 'danger' : muted ? 'muted' : 'accent'"
          :count="missedCount || unreadCount"
          size="sm"
          ring
        />
      </IconButton>
    </div>
    <SupportShortcut :user-id="user.id" :hidden="user.feedbackCardHidden ?? false" compact />
    <VoiceCallWidget v-if="activeVoice" :voice="activeVoice" compact />
    <div class="sidebar-rail__account">
      <Avatar
        :name="displayNameOf(user)"
        :speaking="Boolean(activeVoice && isLocalSpeaking())"
        :src="user.avatarUrl"
        :color-key="user.avatarColorKey"
        :background="user.avatarAccent"
        :hat="myHats.shownHat"
        :size="32"
      />
    </div>
  </div>
</template>
