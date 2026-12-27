<script setup lang="ts">
import {
  Avatar,
  Button,
  EmptyState,
  IconButton,
  Pressable,
  Skeleton,
  type SwipeAction,
  OverlayPresence
} from '@voiceroom/ui-kit/components';
import { iconSm } from '@voiceroom/ui-kit/icon-defaults';
import { Bell, BellOff, CheckCheck, MessageSquare, Search, SquarePen, Trash2 } from '@lucide/vue';
import { computed, markRaw, ref, shallowRef } from 'vue';
import type { ConversationSummary } from '@voiceroom/shared/contracts/messages';
import type { AuthUser } from '@/api/auth';
import { chatDraftScopeKey, loadChatDrafts } from '@/shared/chat/chat-drafts';
import EmojiText from '@/shared/chat/EmojiText.vue';
import { t } from '@/shared/i18n';
import { useNotificationPreferencesStore } from '@/shared/notifications/preferences.store';
import { effectivePresenceStatus } from '@/shared/presence';
import { displayNameOf } from '@/shared/utils/display-name';
import type { ActiveVoice } from '../../model/active-voice';
import { useChatMuted } from '../../model/chat-summary';
import type { FriendMenuTarget } from '../../model/friend-menu';
import { useLobby } from '../../model/lobby-context';
import ChatContextMenu from '../lobby/ChatContextMenu.vue';
import DeleteConversationDialog from '../lobby/DeleteConversationDialog.vue';
import PhoneChatRow from './PhoneChatRow.vue';
import PhoneHeader from './PhoneHeader.vue';

const props = defineProps<{ user: AuthUser; activeVoice: ActiveVoice | null }>();
const emit = defineEmits<{ newChat: []; search: []; toast: [message: string] }>();
const lobby = useLobby();
const preferences = useNotificationPreferencesStore();
const muted = useChatMuted();

const swipedId = ref('');
const menu = shallowRef<FriendMenuTarget | null>(null);
const deleteTarget = shallowRef<ConversationSummary['peer'] | null>(null);
const online = computed(() => lobby.friends.filter((friend) => friend.online));
// Read when the list is shown: a conversation saves its draft before the list returns.
const drafts = computed(() => {
  const saved = loadChatDrafts(props.user.id);
  return new Map(
    lobby.conversations.map(({ peer }) => [
      peer.id,
      saved[chatDraftScopeKey({ type: 'dm', id: peer.id })]?.text.trim() ?? ''
    ])
  );
});

const icons = { read: markRaw(CheckCheck), mute: markRaw(BellOff), unmute: markRaw(Bell), remove: markRaw(Trash2) };

function actionsFor(chat: ConversationSummary): SwipeAction[] {
  const isMuted = muted(chat);
  return [
    {
      id: 'read',
      label: chat.unreadCount > 0 || lobby.manualUnread.includes(chat.peer.id) ? t('Прочитано') : t('Не прочитано'),
      icon: icons.read
    },
    {
      id: 'mute',
      label: isMuted ? t('Со звуком') : t('Без звука'),
      icon: isMuted ? icons.unmute : icons.mute
    },
    { id: 'delete', label: t('Удалить'), icon: icons.remove, tone: 'danger' }
  ];
}

async function run(action: () => Promise<void>, failure: string): Promise<void> {
  try {
    await action();
  } catch (error) {
    emit('toast', error instanceof Error && error.message ? error.message : failure);
  }
}

function act(id: string, chat: ConversationSummary): void {
  const peerId = chat.peer.id;
  if (id === 'delete') deleteTarget.value = chat.peer;
  else if (id === 'mute') {
    void run(
      () => preferences.updatePeerNotificationsMuted(peerId, !muted(chat)),
      t('Не удалось изменить уведомления')
    );
  } else if (lobby.isConversationUnread(peerId)) {
    void run(() => lobby.markConversationRead(peerId), t('Не удалось отметить прочитанное'));
  } else lobby.setManualUnread(peerId, true);
}

function openMenu(anchor: HTMLElement, chat: ConversationSummary): void {
  menu.value = {
    friend: { user: chat.peer, online: chat.isFriend && lobby.isFriendOnline(chat.peer.id) },
    muted: muted(chat),
    isFriend: chat.isFriend,
    canCall: chat.canCall ?? chat.isFriend,
    anchor,
    x: 0,
    y: 0
  };
}

function confirmDelete(): void {
  const peer = deleteTarget.value;
  deleteTarget.value = null;
  if (peer) void run(() => lobby.deleteConversation(peer.id), t('Не удалось удалить переписку'));
}
</script>

<template>
  <PhoneHeader :title="t('Чаты')">
    <IconButton :label="t('Новый чат')" :size="44" @click="emit('newChat')">
      <SquarePen aria-hidden="true" />
    </IconButton>
  </PhoneHeader>
  <div class="phone-screen__scroll" :aria-busy="!lobby.conversationsLoaded && !lobby.conversationsFailed">
    <Button class="phone-screen__find" variant="outline" size="lg" layout="start" @click="emit('search')">
      <template #icon><Search v-bind="iconSm" aria-hidden="true" /></template>
      {{ t('Поиск') }}
    </Button>

    <nav v-if="online.length" class="phone-strip" :aria-label="t('Друзья в сети')">
      <Pressable
        v-for="friend in online"
        :key="friend.user.id"
        class="phone-strip__person"
        :aria-label="displayNameOf(friend.user)"
        @click="lobby.openDm(friend.user.id)"
      >
        <Avatar
          :name="displayNameOf(friend.user)"
          :src="friend.user.avatarUrl"
          :color-key="friend.user.avatarColorKey"
          :background="friend.user.avatarAccent"
          :hat="friend.user.hat"
          :size="56"
          online
          show-dot
          ring="var(--vr-bg)"
        />
        <span class="phone-strip__name"><EmojiText :text="displayNameOf(friend.user)" /></span>
      </Pressable>
    </nav>

    <div v-if="lobby.conversationsFailed && !lobby.conversations.length" class="phone-screen__state">
      <p role="alert">{{ t('Не удалось загрузить чаты') }}</p>
      <Button variant="soft" size="lg" @click="lobby.refreshConversations">{{ t('Повторить') }}</Button>
    </div>
    <div v-else-if="!lobby.conversationsLoaded" class="phone-screen__skeleton" role="status">
      <span class="phone-screen__hidden">{{ t('Загружаем…') }}</span>
      <div v-for="row in 5" :key="row" class="phone-screen__skeleton-row" aria-hidden="true">
        <Skeleton circle width="var(--size-48)" height="var(--size-48)" />
        <Skeleton width="60%" height="var(--size-16)" />
      </div>
    </div>
    <EmptyState
      v-else-if="!lobby.conversations.length"
      :title="t('Пока нет чатов')"
      :text="t('Напишите другу или найдите человека по логину.')"
    >
      <template #icon><MessageSquare /></template>
      <template #action>
        <Button variant="primary" size="lg" @click="emit('newChat')">{{ t('Новый чат') }}</Button>
      </template>
    </EmptyState>
    <ul v-else class="phone-screen__list" :aria-label="t('Чаты')">
      <li v-for="chat in lobby.conversations" :key="chat.peer.id">
        <PhoneChatRow
          :swiped="swipedId === chat.peer.id"
          :conversation="chat"
          :presence="
            effectivePresenceStatus(
              chat.isFriend && lobby.isFriendOnline(chat.peer.id),
              chat.peer.presenceStatus,
              chat.peer.doNotDisturb
            )
          "
          :muted="muted(chat)"
          :unread="lobby.manualUnread.includes(chat.peer.id)"
          :in-call="activeVoice?.friendCall?.peerId === chat.peer.id && activeVoice.friendCall.status !== 'waiting'"
          :typing="lobby.dmTyping.has(chat.peer.id)"
          :draft="drafts.get(chat.peer.id) ?? ''"
          :actions="actionsFor(chat)"
          @update:swiped="(value: boolean) => (swipedId = value ? chat.peer.id : '')"
          @open="lobby.openDm(chat.peer.id)"
          @menu="openMenu($event, chat)"
          @action="act($event, chat)"
        />
      </li>
    </ul>
  </div>
  <ChatContextMenu v-model="menu" presentation="sheet" @toast="emit('toast', $event)" />
  <OverlayPresence :show="Boolean(deleteTarget)">
    <DeleteConversationDialog
      v-if="deleteTarget"
      :login="deleteTarget.login"
      @close="deleteTarget = null"
      @confirm="confirmDelete"
    />
  </OverlayPresence>
</template>
