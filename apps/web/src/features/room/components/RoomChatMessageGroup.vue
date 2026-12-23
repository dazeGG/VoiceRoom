<script setup lang="ts">
import { badgeOf } from '@/shared/badges';
// One author's run of messages in the room chat: the avatar and name (which
// open the author's profile), then each message as a MessageBubble.
import { t } from '@/shared/i18n';
import { computed } from 'vue';
import { MAX_ROOM_MESSAGE_LENGTH } from '@voiceroom/shared/room-message-content';
import type { ChatMessage } from '@/api/rooms';
import { useSessionStore } from '@/features/auth/session.store';
import EmojiText from '@/shared/chat/EmojiText.vue';
import MessageBubble from '@/shared/chat/MessageBubble.vue';
import type { MessageMenuState } from '@/shared/chat/message-menu-state';
import type { ReactionStore } from '@/shared/chat/reaction-store';
import StructuredMessageContent from '@/shared/chat/StructuredMessageContent.vue';
import { AccountBadge, Avatar, HatHint, Pressable } from '@voiceroom/ui-kit/components';
import { useHatHint } from '@/entities/hats/hat-hint';
import { clockTime } from '@/shared/utils/date-format';
import { mentionsUser, type ChatGroup } from '../room-chat-view';

const props = defineProps<{
  group: ChatGroup;
  canOpenProfile: boolean;
  menu: MessageMenuState<ChatMessage>;
  reactions: ReactionStore;
  /** Saves the edited text; rejects when the server refuses, and the editor stays open. */
  onSaveEdit: (messageId: string, text: string) => Promise<void>;
  onMention: (userId: string, label: string, event: MouseEvent) => void;
}>();

const emit = defineEmits<{
  openProfile: [event: MouseEvent];
  authorMenu: [event: MouseEvent];
  jump: [messageId: string];
  copy: [message: ChatMessage];
}>();

const session = useSessionStore();
const { hatHint, hatAction } = useHatHint();
// Someone else's hat tells how it is earned; your own does not.
const hint = computed(() => (props.group.self ? undefined : hatHint(props.group.hat)));
const profileLabel = computed(() =>
  props.group.self ? t('Ваш профиль') : t('Профиль {p0}', { p0: props.group.name })
);
</script>

<template>
  <div class="room-chat-group" data-vr-part="message-group" :data-vr-state="group.self ? 'self' : undefined">
    <Pressable
      v-if="canOpenProfile"
      display="inline-flex"
      class="room-chat-group__avatar-button room-chat-group__trigger"
      aria-haspopup="dialog"
      :aria-label="profileLabel"
      @click="emit('openProfile', $event)"
      @contextmenu="emit('authorMenu', $event)"
    >
      <HatHint
        v-slot="{ motion }"
        :hat="group.hat"
        :label="hint?.label"
        :rule="hint?.rule"
        :action-label="hint?.actionLabel"
        :focusable="false"
        @action="hatAction"
      >
        <Avatar
          class="room-chat-group__avatar"
          data-vr-part="message-avatar"
          :name="group.name"
          :src="group.avatarUrl"
          :background="group.avatarBackground"
          :foreground="group.avatarForeground"
          :hat="group.hat"
          :hat-motion="motion"
          :size="32"
        />
      </HatHint>
    </Pressable>
    <HatHint
      v-else
      v-slot="{ motion }"
      :hat="group.hat"
      :label="hint?.label"
      :rule="hint?.rule"
      :action-label="hint?.actionLabel"
      :focusable="false"
      @action="hatAction"
    >
      <Avatar
        class="room-chat-group__avatar"
        data-vr-part="message-avatar"
        :name="group.name"
        :src="group.avatarUrl"
        :background="group.avatarBackground"
        :foreground="group.avatarForeground"
        :hat="group.hat"
        :hat-motion="motion"
        :size="32"
      />
    </HatHint>
    <div class="room-chat-group__main">
      <div class="room-chat-group__meta">
        <Pressable
          v-if="canOpenProfile"
          display="inline-flex"
          class="room-chat-group__author room-chat-group__trigger"
          data-vr-part="message-author"
          aria-haspopup="dialog"
          :aria-label="profileLabel"
          @click="emit('openProfile', $event)"
          @contextmenu="emit('authorMenu', $event)"
        >
          <EmojiText :text="group.name" /><AccountBadge :badge="badgeOf(group.authorUserId)" />
        </Pressable>
        <span v-else class="room-chat-group__author" data-vr-part="message-author">
          <EmojiText :text="group.name" /><AccountBadge :badge="badgeOf(group.authorUserId)" />
        </span>
        <time
          class="room-chat-group__time"
          data-vr-part="message-time"
          :datetime="new Date(group.messages[0].createdAt).toISOString()"
          >{{ clockTime(group.createdAt) }}</time
        >
      </div>
      <MessageBubble
        v-for="message in group.messages"
        :key="message.id"
        :message="message"
        :text="message.text"
        :author="{ name: group.name, own: group.self }"
        variant="chat-msg"
        :maxlength="MAX_ROOM_MESSAGE_LENGTH"
        :first="message.id === group.messages[0].id"
        :editing="menu.editingId === message.id"
        :menu-open="menu.opened?.message.id === message.id"
        :mentions-me="mentionsUser(message, session.user?.id)"
        :reactions="reactions"
        :user-id="session.user?.id"
        :on-save-edit="(text: string) => onSaveEdit(message.id, text)"
        @menu="(event: MouseEvent) => menu.open(message, event)"
        @jump="(messageId: string) => emit('jump', messageId)"
        @reply="menu.replyTo(message)"
        @copy="emit('copy', message)"
        @close-edit="menu.stopEditing()"
      >
        <template #content="{ shown }">
          <div v-if="!shown.codeOnly || message.editedAt" class="room-chat-group__content">
            <StructuredMessageContent :content="shown.content" :fallback="shown.text" :onmention="onMention" /><span
              v-if="message.editedAt"
              class="room-chat-group__edited"
              >{{ t('(изменено)') }}</span
            >
          </div>
        </template>
      </MessageBubble>
    </div>
  </div>
</template>
