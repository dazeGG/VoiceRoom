<script setup lang="ts">
import type { FriendMenuTarget } from '../../model/friend-menu';
import { useLobby } from '../../model/lobby-context';
import FriendContextMenu from './FriendContextMenu.vue';

const target = defineModel<FriendMenuTarget | null>({ required: true });
const emit = defineEmits<{ toast: [message: string] }>();
const { presentation = 'popover' } = defineProps<{ presentation?: 'popover' | 'sheet' }>();
const lobby = useLobby();
</script>

<template>
  <FriendContextMenu
    v-model="target"
    :presentation="presentation"
    :on-mark-read="lobby.markConversationRead"
    :on-mark-unread="(id) => lobby.setManualUnread(id, true)"
    :is-unread="lobby.isConversationUnread"
    @toast="emit('toast', $event)"
  />
</template>
