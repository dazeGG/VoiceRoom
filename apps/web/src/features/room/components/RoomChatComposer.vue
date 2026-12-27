<script setup lang="ts">
import { IconButton } from '@voiceroom/ui-kit/components';
// The room chat's compose form: text with @mentions, emoji, attachments and a
// reply target. Sending itself belongs to the panel, which owns the messages.
import { t } from '@/shared/i18n';
import { onBeforeUnmount, onMounted, ref, nextTick, useId } from 'vue';
import { ArrowUp, Keyboard, Smile } from '@lucide/vue';
import type { MembershipMember } from '@voiceroom/shared/contracts/membership';
import {
  contentFromPlainText,
  MAX_ROOM_MESSAGE_LENGTH,
  projectRoomMessageContent
} from '@voiceroom/shared/room-message-content';
import type { ChatMessage } from '@/api/rooms';
import { getAppRealtime } from '@/api/realtime';
import { useRoomMembershipStore } from '@/entities/room/room-membership.store';
import { useSessionStore } from '@/features/auth/session.store';
import ComposerEmojiPanel from '@/shared/chat/ComposerEmojiPanel.vue';
import { useComposerEmojiPanel } from '@/shared/chat/use-composer-emoji-panel';
import { keyboardPanelHeight, useVisualViewport } from '@/shared/chat/use-visual-viewport';
import { usePortraitCallLayout } from '../mobile-call-layout';
import AttachmentComposer from '@/shared/chat/AttachmentComposer.vue';
import AttachmentUploadControl from '@/shared/chat/AttachmentUploadControl.vue';
import type { AttachmentComposeStore } from '@/shared/chat/attachment-compose';
import type { ChatDraft } from '@/shared/chat/use-chat-draft';
import { entersNewLine, pasteAttachments, sendOrEditLast } from '@/shared/chat/composer-input';
import type { ComposerHandle } from '@/shared/chat/composer-handle';
import ComposerEmojiPicker from '@/shared/chat/ComposerEmojiPicker.vue';
import EmojiComposer from '@/shared/chat/EmojiComposer.vue';
import MentionAutocomplete from '@/shared/chat/MentionAutocomplete.vue';
import ReplyTargetBar from '@/shared/chat/ReplyTargetBar.vue';
import type { OutgoingContext } from '@/shared/chat/outbox';
import { replyQuote } from '@/shared/chat/reply-store';
import TypingIndicator from '@/shared/chat/TypingIndicator.vue';
import { createTypingNotifier } from '@/shared/chat/typing';
import type { OutgoingRoomMessage } from '../use-room-chat-session';

const props = defineProps<{
  roomId: string;
  draft: ChatDraft;
  media: AttachmentComposeStore | null;
  /** Mentions are offered and sent as structured content. */
  typingLabel: string;
  /** ArrowUp in an empty field; answers whether a message went into editing. */
  onEditLast: () => boolean;
}>();

const emit = defineEmits<{
  /** Puts the message on its way; the panel shows it until the server has it. */
  send: [message: OutgoingRoomMessage, context: OutgoingContext];
  jump: [messageId: string];
  toast: [message: string, options?: { variant?: 'error' }];
}>();

const replyTarget = defineModel<ChatMessage | null>('replyTarget', { default: null });

const session = useSessionStore();
const membership = useRoomMembershipStore();
const input = ref<ComposerHandle | null>(null);
const { text, mentions } = props.draft;
const mentionListId = useId();
const portrait = usePortraitCallLayout();
const emoji = useComposerEmojiPanel(input);
useVisualViewport(() => portrait.value);

const typingNotifier = createTypingNotifier((activity) => {
  if (props.roomId) getAppRealtime().send('room.chat.typing', { roomId: props.roomId, activity });
});

function focus(): void {
  input.value?.focus();
}

defineExpose({ focus });

onMounted(() => window.addEventListener('pagehide', props.draft.persist));
onBeforeUnmount(() => {
  window.removeEventListener('pagehide', props.draft.persist);
  props.draft.persist();
});

async function updateMentionCandidates(): Promise<void> {
  const selfId = session.user?.id;
  if (!selfId || !input.value) {
    mentions.close();
    return;
  }
  const caret = input.value.getSelection().start;
  const query = mentions.update(text.value, caret);
  if (!query && !text.value.slice(0, caret).endsWith('@')) return;
  await membership.loadRoomMembership(props.roomId, { query });
  if (mentions.query !== query) return;
  mentions.setCandidates(
    membership.getRoomMembership(props.roomId).members.filter((member) => member.userId !== selfId)
  );
}

function chooseMention(member: MembershipMember): void {
  if (!input.value) return;
  const selected = mentions.choose(text.value, input.value.getSelection().start, member);
  if (!selected) return;
  text.value = selected.text;
  props.draft.schedule();
  void nextTick().then(() => {
    input.value?.focus();
    input.value?.setSelection(selected.caret);
  });
}

// Typing, a pasted or picked emoji (both arrive as input) all come through here.
function onInput(): void {
  void updateMentionCandidates();
  if (text.value.trim()) typingNotifier.notify();
  props.draft.schedule();
}

// The field empties at once and stays writable: the message joins the
// panel's outbox, which shows it in the chat until the server has it, so the
// next one can be written and sent while the previous is still on its way.
async function submit(event?: SubmitEvent): Promise<void> {
  event?.preventDefault();
  if (!props.roomId) return;
  // Do not collapse whitespace; newlines are intentional.
  const message = text.value;
  const withMedia = Boolean(props.media?.canSend);
  if (!message.trim() && !withMedia) return;
  // An image-to-file fallback may still be reserving its new slot.
  if (props.media?.busy || (props.media?.drafts.length && !props.media.canSend)) return;

  const mentionContent = mentions.selected.length ? mentions.toContent(message) : undefined;
  const target = replyTarget.value;
  emit(
    'send',
    {
      text: mentionContent ? projectRoomMessageContent(mentionContent, message) : message,
      content: mentionContent ?? contentFromPlainText(message) ?? undefined,
      attachmentIds: withMedia ? (props.media?.readyIds ?? []) : [],
      replyTo: target ? { messageId: target.id } : undefined
    },
    {
      attachments: withMedia ? props.media?.readyAttachments : [],
      reply: target
        ? replyQuote(target.id, { id: target.authorUserId || target.peerId, name: target.name }, target.text)
        : undefined
    }
  );
  props.draft.clear();
  replyTarget.value = null;
  // The uploaded images now belong to the message; the field starts afresh.
  if (withMedia) props.media?.clearBound();
  typingNotifier.reset();
  await nextTick();
  // A phone keeps the keyboard as it was: the send button never takes focus.
  if (!portrait.value) focus();
}

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (mentions.isOpen) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      mentions.move(event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      const member = mentions.candidates[mentions.activeIndex];
      if (member) chooseMention(member);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      mentions.close();
      return;
    }
  }
  sendOrEditLast(event, { empty: !text.value.trim(), send: () => void submit(), editLast: props.onEditLast });
}

const onPaste = (event: ClipboardEvent): Promise<void> =>
  pasteAttachments(props.media, event, (message) => emit('toast', message, { variant: 'error' }));
</script>

<template>
  <form
    class="room-chat-composer"
    :class="{ 'phone-composer': portrait }"
    data-vr-part="composer"
    @submit="submit"
    @paste="onPaste"
  >
    <div class="room-chat-composer__row attachment-compose">
      <ReplyTargetBar
        v-if="replyTarget"
        :target="{
          messageId: replyTarget.id,
          deleted: false,
          author: { id: replyTarget.authorUserId || replyTarget.peerId, name: replyTarget.name },
          text: replyTarget.text
        }"
        :portrait="portrait"
        :on-jump="(messageId: string) => emit('jump', messageId)"
        @cancel="replyTarget = null"
      />
      <AttachmentComposer v-if="media" :store="media" />
      <div class="attachment-compose__controls">
        <AttachmentUploadControl
          v-if="media"
          :store="media"
          :portrait="portrait"
          @error="(message: string) => emit('toast', message, { variant: 'error' })"
        />
        <div class="phone-composer__field">
          <EmojiComposer
            ref="input"
            v-model="text"
            class="room-chat-composer__input"
            data-vr-part="composer-input"
            :maxlength="MAX_ROOM_MESSAGE_LENGTH"
            markdown
            :aria-controls="mentions.isOpen ? mentionListId : undefined"
            :aria-autocomplete="mentions.isOpen ? 'list' : undefined"
            :aria-activedescendant="
              mentions.isOpen && mentions.candidates[mentions.activeIndex]
                ? mentionListId + '-' + mentions.candidates[mentions.activeIndex]?.userId
                : undefined
            "
            :placeholder="portrait ? t('Сообщение') : t('Написать в комнату…')"
            :aria-label="portrait ? t('Сообщение в комнату') : undefined"
            :enterkeyhint="entersNewLine() ? 'enter' : 'send'"
            @focus="emoji.close()"
            @keydown="onKeydown"
            @input="onInput"
            @compositionstart="mentions.setComposing(true)"
            @compositionend="
              mentions.setComposing(false);
              void updateMentionCandidates();
            "
          />
          <IconButton
            v-if="portrait"
            pill
            :label="emoji.open.value ? t('Клавиатура') : t('Эмодзи')"
            :size="44"
            :aria-pressed="emoji.open.value"
            @click="emoji.toggle(keyboardPanelHeight())"
          >
            <Keyboard v-if="emoji.open.value" aria-hidden="true" />
            <Smile v-else aria-hidden="true" />
          </IconButton>
        </div>
        <ComposerEmojiPicker
          v-if="!portrait"
          :user-id="session.user?.id ?? ''"
          @pick="(emoji: string) => input?.insertText(emoji)"
          @browse="typingNotifier.notify('emoji')"
        />
        <IconButton
          class="room-chat-composer__send"
          data-vr-part="composer-send"
          type="submit"
          :pill="portrait"
          :label="t('Отправить')"
          :disabled="media?.busy || !(text.trim() || media?.canSend)"
          :size="portrait ? 44 : 32"
          variant="primary"
          @mousedown.prevent
        >
          <ArrowUp aria-hidden="true" />
        </IconButton>
      </div>
      <ComposerEmojiPanel
        v-if="portrait && emoji.open.value"
        :user-id="session.user?.id ?? ''"
        :height="emoji.height.value"
        @pick="emoji.insert"
        @browse="typingNotifier.notify('emoji')"
      />
    </div>
    <MentionAutocomplete
      v-if="mentions.isOpen"
      :id="mentionListId"
      :candidates="mentions.candidates"
      :active-index="mentions.activeIndex"
      @select="chooseMention"
    />
    <TypingIndicator :label="typingLabel" />
  </form>
</template>
