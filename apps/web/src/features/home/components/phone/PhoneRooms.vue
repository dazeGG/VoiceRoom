<script setup lang="ts">
import {
  Button,
  ContextMenu,
  EmptyState,
  Field,
  IconButton,
  TextField,
  OverlayPresence
} from '@voiceroom/ui-kit/components';
import { iconSm } from '@voiceroom/ui-kit/icon-defaults';
import { AudioLines, Plus } from '@lucide/vue';
import { computed, ref, shallowRef } from 'vue';
import type { OwnedRoom } from '@/api/auth';
import { useRoomPresenceStore } from '@/entities/room/room-presence.store';
import { useGradualList } from '@/shared/chat/use-gradual-rows';
import { t } from '@/shared/i18n';
import { RoomMenuContent } from '@/shared/components/room-menu';
import { useNotificationPreferencesStore } from '@/shared/notifications/preferences.store';
import { useLobby } from '../../model/lobby-context';
import { roomDisplayName } from '../../model/rooms';
import PhoneHeader from './PhoneHeader.vue';
import PhoneRoomRow from './PhoneRoomRow.vue';

const props = defineProps<{ rooms: OwnedRoom[] }>();
const emit = defineEmits<{
  openRoom: [roomId: string];
  createRoom: [];
  joinCode: [code: string];
  roomsChanged: [];
  openRoomSettings: [roomId: string];
  toast: [message: string];
}>();
const lobby = useLobby();
const roomPresence = useRoomPresenceStore();
const { notificationPreferences } = useNotificationPreferencesStore();

const joinCode = ref('');
const sortedRooms = computed(() =>
  [...props.rooms].sort((a, b) => b.peers - a.peers || (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0))
);
const shownRooms = useGradualList(() => sortedRooms.value, 12);
const contextRoomId = ref('');
const contextTrigger = shallowRef<HTMLElement | null>(null);
const contextRoom = computed(() => props.rooms.find((room) => room.roomId === contextRoomId.value));

function submitJoinCode(): void {
  if (!joinCode.value.trim()) return;
  emit('joinCode', joinCode.value);
  joinCode.value = '';
}

function openMenu(anchor: HTMLElement, roomId: string): void {
  contextTrigger.value = anchor;
  contextRoomId.value = roomId;
}

const presentUserIds = (roomId: string): Set<string> =>
  new Set(
    (roomPresence.peersByRoomId[roomId] ?? []).flatMap((peer) => (peer.accountUserId ? [peer.accountUserId] : []))
  );
</script>

<template>
  <PhoneHeader :title="t('Комнаты')">
    <IconButton :label="t('Создать комнату')" :size="44" @click="emit('createRoom')">
      <Plus aria-hidden="true" />
    </IconButton>
  </PhoneHeader>
  <div class="phone-screen__scroll">
    <form class="phone-rooms__join" @submit.prevent="submitJoinCode">
      <Field visually-hidden-label :label="t('Код или ссылка на комнату')">
        <!-- A room code, not a credential: password managers leave a search field alone. -->
        <TextField
          v-model="joinCode"
          type="search"
          size="lg"
          variant="mono"
          name="room-search"
          :placeholder="t('Код или ссылка')"
          autocapitalize="off"
          autocomplete="off"
          spellcheck="false"
          data-1p-ignore
          data-lpignore="true"
          data-bwignore
        >
          <template #action>
            <Button variant="outline" size="lg" type="submit">{{ t('Войти') }}</Button>
          </template>
        </TextField>
      </Field>
    </form>

    <EmptyState v-if="!rooms.length" :title="t('У вас пока нет комнат')">
      <template #icon><AudioLines v-bind="iconSm" /></template>
      <template #action>
        <Button variant="primary" size="lg" @click="emit('createRoom')">{{ t('Создать комнату') }}</Button>
      </template>
    </EmptyState>
    <ul v-else class="phone-screen__list" :aria-label="t('Комнаты')">
      <li v-for="room in shownRooms" :key="room.roomId">
        <PhoneRoomRow
          :room="room"
          :peers="roomPresence.peersByRoomId[room.roomId] ?? []"
          :unread="roomPresence.unreadCountByRoomId[room.roomId] ?? room.unreadCount ?? 0"
          :muted="notificationPreferences.mutedRoomIds.includes(room.roomId)"
          @open="emit('openRoom', room.roomId)"
          @menu="openMenu($event, room.roomId)"
        />
      </li>
    </ul>
  </div>

  <OverlayPresence :show="Boolean(contextRoom)">
    <ContextMenu
      v-if="contextRoom"
      open
      presentation="sheet"
      :x="0"
      :y="0"
      v-bind="{ ariaLabel: t('Меню комнаты {p0}', { p0: roomDisplayName(contextRoom) }) }"
      :restore-focus="contextTrigger"
      @close="contextRoomId = ''"
    >
      <template #default="{ close }">
        <RoomMenuContent
          :key="contextRoom.roomId"
          :room-id="contextRoom.roomId"
          :name="roomDisplayName(contextRoom)"
          :avatar-url="contextRoom.avatarUrl"
          :relationship="contextRoom.relationship"
          :friends="lobby.friends"
          :present-user-ids="presentUserIds(contextRoom.roomId)"
          :can-close="(roomId: string) => contextRoomId === roomId"
          :on-open-settings="
            contextRoom.relationship === 'owner' ? () => emit('openRoomSettings', contextRoomId) : undefined
          "
          @close="close"
          @rooms-changed="emit('roomsChanged')"
          @toast="(message: string) => emit('toast', message)"
        />
      </template>
    </ContextMenu>
  </OverlayPresence>
</template>
