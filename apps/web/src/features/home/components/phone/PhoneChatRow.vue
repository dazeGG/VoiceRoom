<script setup lang="ts">
import { isOfficialAccount } from '@voiceroom/shared/official-account';
import { AccountBadge, Avatar, Badge, Pressable, SwipeActions, usePress } from '@voiceroom/ui-kit/components';
import type { SwipeAction } from '@voiceroom/ui-kit/components';
import { iconSm, iconStroke, iconXs } from '@voiceroom/ui-kit/icon-defaults';
import { BellOff, Mic, Phone } from '@lucide/vue';
import { computed, useId, useTemplateRef } from 'vue';
import type { ConversationSummary } from '@voiceroom/shared/contracts/messages';
import { badgeOf } from '@/shared/badges';
import EmojiText from '@/shared/chat/EmojiText.vue';
import { formatNumber, t } from '@/shared/i18n';
import type { PresenceStatus } from '@/shared/presence';
import { useChatSummary } from '../../model/chat-summary';

const props = defineProps<{
  conversation: ConversationSummary;
  presence: PresenceStatus;
  muted: boolean;
  unread: boolean;
  inCall: boolean;
  typing: boolean;
  /** The unsent text of this chat on this device. */
  draft: string;
  actions: SwipeAction[];
}>();
const open = defineModel<boolean>('swiped', { required: true });
const emit = defineEmits<{ open: []; menu: [anchor: HTMLElement]; action: [id: string] }>();

const { name, dateTime, time, preview, voice, missedCount, missedLabel } = useChatSummary(() => props.conversation);
const official = computed(() => isOfficialAccount(props.conversation.peer));
const captionId = useId();
const root = useTemplateRef<HTMLElement>('root');

function openMenu(): void {
  const anchor = root.value?.querySelector('button');
  if (!anchor) return;
  open.value = false;
  emit('menu', anchor);
}
const press = usePress({ onLongPress: openMenu });
</script>

<template>
  <SwipeActions v-model:open="open" :actions="actions" @select="emit('action', $event)">
    <div ref="root" class="phone-chat-row" v-bind="press">
      <Pressable
        class="phone-chat-row__body"
        display="flex"
        inset
        hoverable
        :aria-label="name"
        :aria-describedby="captionId"
        aria-haspopup="menu"
        @click="emit('open')"
        @contextmenu.prevent="openMenu"
      >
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
          :size="48"
          ring="var(--vr-bg)"
        />
        <span class="phone-chat-row__text">
          <span class="phone-chat-row__title">
            <span class="phone-chat-row__name"><EmojiText :text="name" /></span>
            <AccountBadge :badge="conversation.peer.badge ?? badgeOf(conversation.peer.id)" />
            <span v-if="muted" class="phone-chat-row__muted" role="img" :aria-label="t('Уведомления отключены')">
              <BellOff :size="14" :stroke-width="iconStroke" aria-hidden="true" />
            </span>
          </span>
          <span :id="captionId" class="phone-chat-row__caption">
            <span v-if="typing" class="phone-chat-row__live">{{ t('печатает…') }}</span>
            <span v-else-if="inCall" class="phone-chat-row__live">
              <Phone v-bind="iconXs" aria-hidden="true" />{{ t('В звонке') }}
            </span>
            <template v-else-if="draft">
              <span class="phone-chat-row__draft">{{ t('Черновик:') }}</span> <EmojiText :text="draft" />
            </template>
            <template v-else
              ><Mic v-if="voice" class="phone-chat-row__voice" aria-hidden="true" /><EmojiText :text="preview"
            /></template>
          </span>
        </span>
        <span class="phone-chat-row__meta">
          <time class="phone-chat-row__time" :datetime="dateTime">{{ time }}</time>
          <span class="phone-chat-row__badges">
            <span v-if="missedCount > 0" class="phone-chat-row__missed">
              <Phone v-bind="iconSm" aria-hidden="true" />
              <Badge tone="danger" :count="missedCount" :label="missedLabel" />
            </span>
            <Badge
              v-if="unread && !conversation.unreadCount"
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
      </Pressable>
    </div>
  </SwipeActions>
</template>
