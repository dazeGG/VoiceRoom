<script setup lang="ts">
// The face, name and time over one author's run of messages in a desktop room
// chat, with the messages beside the face: of a sent run (RoomChatMessageGroup)
// and of one still on its way.
import { computed } from 'vue';
import { AccountBadge, Avatar, HatHint, Pressable } from '@voiceroom/ui-kit/components';
import { useHatHint } from '@/entities/hats/hat-hint';
import { badgeOf } from '@/shared/badges';
import EmojiText from '@/shared/chat/EmojiText.vue';
import { t } from '@/shared/i18n';
import { clockTime } from '@/shared/utils/date-format';
import type { ChatGroup } from '../room-chat-view';

const props = defineProps<{ group: ChatGroup; canOpenProfile: boolean }>();

const emit = defineEmits<{ openProfile: [event: MouseEvent]; authorMenu: [event: MouseEvent] }>();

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
      <slot />
    </div>
  </div>
</template>
