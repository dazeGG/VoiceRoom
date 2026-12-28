<script setup lang="ts">
// One sender's run of messages in a direct chat: the avatar and name on a
// desktop, bubbles on a phone. A component of its own, so a message that
// arrives, a typing line or an older page does not re-render the other groups.
import { computed } from 'vue';
import type { AuthUser } from '@/api/auth';
import type { DirectMessage } from '@/api/dm';
import type { PublicUser } from '@/api/friends';
import MessageBubble from '@/shared/chat/MessageBubble.vue';
import type { MessageMenuState } from '@/shared/chat/message-menu-state';
import MessageState from '@/shared/chat/MessageState.vue';
import PhoneMessageRow from '@/shared/chat/PhoneMessageRow.vue';
import type { ReactionStore } from '@/shared/chat/reaction-store';
import StructuredMessageContent from '@/shared/chat/StructuredMessageContent.vue';
import { t } from '@/shared/i18n';
import { clockTime } from '@/shared/utils/date-format';
import { displayNameOf } from '@/shared/utils/display-name';
import DmInviteCard from './DmInviteCard.vue';
import DmRunFrame from './DmRunFrame.vue';
import { isOrdinaryMessage, stateOf, type DmGroup } from './dm-groups';

const { group, peer, menu } = defineProps<{
  group: DmGroup;
  peerId: string;
  peer: PublicUser | null;
  self: AuthUser;
  /** The official VoiceRoom account, drawn with the brand avatar. */
  official: boolean;
  phone: boolean;
  canReply: boolean;
  menu: MessageMenuState<DirectMessage>;
  reactions: ReactionStore;
  /** The invitation being answered, in any group. */
  responding: string;
  /** Saves the edited text; rejects when the server refuses, and the editor stays open. */
  onSaveEdit: (messageId: string, text: string) => Promise<void>;
}>();

const emit = defineEmits<{
  openProfile: [event: MouseEvent, fromMe: boolean];
  menu: [message: DirectMessage, event: MouseEvent];
  openPhoto: [attachmentId: string];
  jump: [messageId: string];
  copy: [message: DirectMessage];
  respond: [message: DirectMessage, action: 'accept' | 'decline'];
}>();

const peerName = computed(() => (peer ? displayNameOf(peer) : ''));
const author = computed(() => ({ name: peerName.value, own: group.fromMe }));

/** This group's message out of the thread-wide state; '' for every other group, which then stays as it is. */
const own = (messageId: string | undefined): string =>
  messageId && group.bubbles.some((bubble) => bubble.id === messageId) ? messageId : '';
const openedId = computed(() => own(menu.opened?.message.id));
const editingId = computed(() => own(menu.editingId));
</script>

<template>
  <div
    v-if="phone"
    class="dm-group dm-group--phone"
    data-vr-part="message-group"
    :data-vr-state="group.fromMe ? 'self' : undefined"
  >
    <PhoneMessageRow
      v-for="bubble in group.bubbles"
      :key="bubble.id"
      :own="group.fromMe"
      :last="bubble.id === group.bubbles[group.bubbles.length - 1]?.id"
      :inert="!isOrdinaryMessage(bubble)"
      :can-reply="canReply"
      @menu="(event: MouseEvent) => emit('menu', bubble, event)"
      @reply="menu.replyTo(bubble)"
      @heart="void reactions.toggle(bubble.id, '❤️')"
    >
      <MessageBubble
        phone
        :message="bubble"
        :text="bubble.body"
        :author="author"
        variant="dm-msg"
        :maxlength="2000"
        :first="bubble.id === group.bubbles[0].id"
        :editing="false"
        :menu-open="openedId === bubble.id || editingId === bubble.id"
        :reactions="reactions"
        :user-id="self.id"
        :on-save-edit="(text: string) => onSaveEdit(bubble.id, text)"
        @open-photo="(attachmentId: string) => emit('openPhoto', attachmentId)"
        @jump="(messageId: string) => emit('jump', messageId)"
      >
        <template v-if="bubble.invite" #card>
          <DmInviteCard
            :invite="bubble.invite"
            :from-me="group.fromMe"
            :busy="responding === bubble.id"
            @respond="(action: 'accept' | 'decline') => emit('respond', bubble, action)"
          />
        </template>
        <template #content="{ shown }">
          <div v-if="shown.text.trim()" class="dm-group__content">
            <StructuredMessageContent :fallback="shown.text" />
          </div>
        </template>
        <template #footer>
          <span class="phone-message__meta">
            <span v-if="bubble.editedAt">{{ t('изм.') }}</span>
            <time data-vr-part="message-time" :datetime="new Date(bubble.createdAt).toISOString()">{{
              clockTime(bubble.createdAt)
            }}</time>
            <MessageState v-if="group.fromMe" :state="stateOf(bubble)" />
          </span>
        </template>
      </MessageBubble>
    </PhoneMessageRow>
  </div>
  <DmRunFrame
    v-else
    :from-me="group.fromMe"
    :peer-id="peerId"
    :peer="peer"
    :self="self"
    :official="official"
    :created-at="group.bubbles[0].createdAt"
    @open-profile="(event: MouseEvent) => emit('openProfile', event, group.fromMe)"
  >
    <MessageBubble
      v-for="bubble in group.bubbles"
      :key="bubble.id"
      :message="bubble"
      :text="bubble.body"
      :author="author"
      variant="dm-msg"
      :maxlength="2000"
      :first="bubble.id === group.bubbles[0].id"
      :editing="canReply && editingId === bubble.id"
      :menu-open="openedId === bubble.id"
      :reactions="reactions"
      :user-id="self.id"
      :on-save-edit="(text: string) => onSaveEdit(bubble.id, text)"
      @menu="(event: MouseEvent) => emit('menu', bubble, event)"
      @jump="(messageId: string) => emit('jump', messageId)"
      @reply="menu.replyTo(bubble)"
      @copy="emit('copy', bubble)"
      @close-edit="menu.stopEditing()"
    >
      <template v-if="bubble.invite" #card>
        <DmInviteCard
          :invite="bubble.invite"
          :from-me="group.fromMe"
          :busy="responding === bubble.id"
          @respond="(action: 'accept' | 'decline') => emit('respond', bubble, action)"
        />
      </template>
      <template #content="{ shown }">
        <div v-if="shown.text.trim() || (shown.match && bubble.editedAt)" class="dm-group__content">
          <StructuredMessageContent :fallback="shown.text" /><span v-if="bubble.editedAt" class="dm-group__edited">{{
            t('(изменено)')
          }}</span
          ><span v-if="group.fromMe && shown.text.trim()" class="message-bubble__state"
            ><MessageState :state="stateOf(bubble)"
          /></span>
        </div>
      </template>
      <template v-if="group.fromMe" #state><MessageState :state="stateOf(bubble)" /></template>
    </MessageBubble>
  </DmRunFrame>
</template>
