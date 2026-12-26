<script setup lang="ts">
import { isOfficialAccount } from '@voiceroom/shared/official-account';
import { AccountBadge, Avatar, Badge, ListItem } from '@voiceroom/ui-kit/components';
import { iconStroke, iconXs } from '@voiceroom/ui-kit/icon-defaults';
import { BellOff, Mic, Phone } from '@lucide/vue';
import { computed } from 'vue';
import type { ConversationSummary } from '@voiceroom/shared/contracts/messages';
import { badgeOf } from '@/shared/badges';
import EmojiText from '@/shared/chat/EmojiText.vue';
import { formatNumber, t } from '@/shared/i18n';
import type { PresenceStatus } from '@/shared/presence';
import { useChatSummary } from '../../model/chat-summary';

const { conversation, presence, muted, selected, inCall, manualUnread } = defineProps<{
  conversation: ConversationSummary;
  presence: PresenceStatus;
  muted: boolean;
  manualUnread: boolean;
  selected: boolean;
  inCall: boolean;
}>();
const emit = defineEmits<{ open: []; menu: [event: MouseEvent | KeyboardEvent] }>();
const official = computed(() => isOfficialAccount(conversation.peer));
const { name, dateTime, time, preview, voice, missedCount, missedLabel } = useChatSummary(() => conversation);

// Public hook for user CSS. A muted chat still counts as unread.
const vrState = computed(
  () =>
    [selected && 'current', (conversation.unreadCount > 0 || manualUnread || missedCount.value > 0) && 'unread']
      .filter(Boolean)
      .join(' ') || undefined
);
</script>

<template>
  <ListItem
    class="chat-row"
    data-vr-part="sidebar-chat"
    :data-vr-state="vrState"
    interactive
    :aria-label="name"
    :aria-current="selected ? 'true' : undefined"
    aria-haspopup="menu"
    @activate="emit('open')"
    @contextmenu="emit('menu', $event)"
    @keydown="emit('menu', $event)"
  >
    <template #leading>
      <Avatar
        :name="name"
        :src="conversation.peer.avatarUrl"
        :color-key="conversation.peer.avatarColorKey"
        :background="conversation.peer.avatarAccent"
        :brand="official"
        :hat="conversation.peer.hat"
        :online="presence === 'online'"
        :afk="presence === 'away'"
        :dnd="presence === 'dnd'"
        :show-dot="!official"
        :size="36"
        ring="var(--vr-surface)"
      />
    </template>
    <template #title>
      <span class="chat-row__title">
        <span class="chat-row__name"><EmojiText :text="name" /></span
        ><AccountBadge :badge="conversation.peer.badge ?? badgeOf(conversation.peer.id)" />
        <span
          v-if="muted"
          class="chat-row__muted"
          role="img"
          :aria-label="t('Уведомления отключены')"
          :title="t('Уведомления отключены')"
        >
          <BellOff :size="14" :stroke-width="iconStroke" aria-hidden="true" />
        </span>
      </span>
    </template>
    <template #caption>
      <!-- A live call with this person replaces the last message, in the call's own colour. -->
      <span v-if="inCall" class="chat-row__live">
        <Phone v-bind="iconXs" aria-hidden="true" />{{ t('В звонке') }}
      </span>
      <template v-else
        ><Mic v-if="voice" class="chat-row__voice" aria-hidden="true" /><EmojiText :text="preview"
      /></template>
    </template>
    <template #meta>
      <span class="chat-row__activity">
        <time class="chat-row__time" :datetime="dateTime">{{ time }}</time>
        <span class="chat-row__badges">
          <Badge v-if="missedCount > 0" tone="danger" :count="missedCount" :label="missedLabel" />
          <Badge
            v-if="manualUnread && !conversation.unreadCount"
            variant="dot"
            :tone="muted ? 'muted' : 'accent'"
            :label="t('Непрочитанный чат')"
          />
          <Badge
            v-if="conversation.unreadCount > 0"
            :tone="muted ? 'muted' : 'accent'"
            :count="conversation.unreadCount"
            :label="t('{p0} непрочитанных', { p0: formatNumber(conversation.unreadCount) })"
          />
        </span>
      </span>
    </template>
  </ListItem>
</template>
