<script setup lang="ts">
import { Button, IconButton } from '@voiceroom/ui-kit/components';
// The compose field of one thread. It is mounted per thread, so the unsent
// text it brings back and stores belongs to that thread alone.
import { t } from '@/shared/i18n';
import { ArrowUp, Check, Keyboard, Mic, Smile } from '@lucide/vue';
import { isOfficialAccount } from '@voiceroom/shared/official-account';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { DirectMessage } from '@/api/dm';
import { getAppRealtime } from '@/api/realtime';
import { useCallActivityStore } from '@/shared/call-activity.store';
import AttachmentComposer from '@/shared/chat/AttachmentComposer.vue';
import AttachmentUploadControl from '@/shared/chat/AttachmentUploadControl.vue';
import type { AttachmentComposeStore } from '@/shared/chat/attachment-compose';
import ComposerEditBar from '@/shared/chat/ComposerEditBar.vue';
import ComposerEmojiPanel from '@/shared/chat/ComposerEmojiPanel.vue';
import type { ComposerHandle } from '@/shared/chat/composer-handle';
import { entersNewLine, pasteAttachments, sendOrEditLast } from '@/shared/chat/composer-input';
import ComposerEmojiPicker from '@/shared/chat/ComposerEmojiPicker.vue';
import EmojiComposer from '@/shared/chat/EmojiComposer.vue';
import { replyQuote, type ReplyTarget } from '@/shared/chat/reply-store';
import ReplyTargetBar from '@/shared/chat/ReplyTargetBar.vue';
import TypingIndicator from '@/shared/chat/TypingIndicator.vue';
import { createTypingNotifier } from '@/shared/chat/typing';
import { useChatDraft } from '@/shared/chat/use-chat-draft';
import { useComposerEmojiPanel } from '@/shared/chat/use-composer-emoji-panel';
import { keyboardPanelHeight, useVisualViewport } from '@/shared/chat/use-visual-viewport';
import { voiceRecorderType } from '@/shared/chat/voice-capture';
import { getVoiceNoteStore } from '@/shared/chat/voice-note-store';
import VoiceRecorderBar from '@/shared/chat/VoiceRecorderBar.vue';
import { buildDiagnostics } from '@/features/support/diagnostics';
import { useLobby } from '../../../model/lobby-context';
import { useToastsStore } from '../../../model/toasts.store';
import { docsUrl } from '@/shared/docs-url';
import { useSessionStore } from '@/features/auth/session.store';
import { displayNameOf } from '@/shared/utils/display-name';

const {
  peerId,
  selfId,
  peerName,
  media,
  typingLabel,
  onEditLast,
  portrait,
  editing = null
} = defineProps<{
  peerId: string;
  selfId: string;
  peerName: string;
  media: AttachmentComposeStore | null;
  /** Who is typing on the other side, if anyone. */
  typingLabel: string;
  /** ArrowUp in an empty field; answers whether a message went into editing. */
  onEditLast: () => boolean;
  /** A portrait phone. */
  portrait?: boolean;
  /** The message being changed in the composer (phones; desktop edits in place). */
  editing?: { id: string; text: string } | null;
}>();

const emit = defineEmits<{ jump: [messageId: string]; 'save-edit': [text: string]; 'cancel-edit': [] }>();

const replyTarget = defineModel<DirectMessage | null>('replyTarget', { default: null });

const lobby = useLobby();
const session = useSessionStore();
const { pushToast } = useToastsStore();
const callActivity = useCallActivityStore();

const input = ref<ComposerHandle | null>(null);
// The thread is fixed for this component's life.
const conversation = { type: 'dm' as const, id: peerId };
const official = isOfficialAccount({ id: peerId });
const buildSupportReport = (signal: AbortSignal) => buildDiagnostics(new Date(), signal);
const draft = useChatDraft(conversation);
draft.restore(selfId);
const draftText = draft.text;

// An edit has its own text, so the unsent draft waits untouched.
const editText = ref('');
const fieldText = computed({
  get: () => (editing ? editText.value : draftText.value),
  set: (next: string) => {
    if (editing) editText.value = next;
    else draftText.value = next;
  }
});

const typingNotifier = createTypingNotifier((activity) => {
  getAppRealtime().send('dm.typing', { userId: conversation.id, activity });
});

const emoji = useComposerEmojiPanel(input);
useVisualViewport(() => Boolean(portrait));

const voice = getVoiceNoteStore(selfId, peerId);
const voiceSupported = voiceRecorderType() !== null;
// An edit takes the composer; the recording waits behind it.
const recording = computed(() => voice.phase !== 'idle' && !editing);
const offersVoice = computed(() => voiceSupported && !editing && !fieldText.value.trim() && !media?.drafts.length);
const canSubmit = computed(() =>
  editing ? Boolean(editText.value.trim()) : Boolean(!media?.busy && (draftText.value.trim() || media?.canSend))
);
const placeholder = computed(() => {
  if (portrait) return media?.drafts.length && !editing ? t('Добавить подпись…') : t('Сообщение');
  return official ? t('Напишите, что улучшить или что работает не так…') : t('Написать сообщение…');
});

function focus(): void {
  emoji.close();
  input.value?.focus();
}

defineExpose({ focus });

// Typing and picked emoji both arrive as input, so this is every edit.
function onInput(): void {
  if (editing) return;
  if (draftText.value.trim()) typingNotifier.notify();
  draft.schedule();
}

watch(
  () => editing?.id,
  (id) => {
    if (!id) return;
    if (voice.phase === 'recording' || voice.phase === 'starting') void voice.stop();
    editText.value = editing?.text ?? '';
    emoji.close();
    void nextTick().then(() => {
      input.value?.focus();
      input.value?.setSelection(editText.value.length);
    });
  },
  { immediate: true }
);

watch(
  () => callActivity.active,
  (active) => {
    // A call takes the microphone; what was said is kept.
    if (active && (voice.phase === 'recording' || voice.phase === 'starting')) void voice.stop();
  }
);

onMounted(() => {
  // On a phone focus would raise the keyboard over the conversation.
  if (!portrait) void nextTick().then(focus);
  window.addEventListener('pagehide', draft.persist);
});

onBeforeUnmount(() => {
  window.removeEventListener('pagehide', draft.persist);
  draft.persist();
  typingNotifier.reset();
  // The microphone closes; the recording waits for the thread to be opened again.
  if (voice.phase === 'recording' || voice.phase === 'starting') void voice.stop();
});

// The field empties at once and stays writable: the message joins the
// thread's outbox, which shows it until the server has it, so the next one
// can be written and sent while the previous is still on its way.
async function submit(): Promise<void> {
  if (editing) {
    const next = editText.value.trim();
    if (!next) return;
    if (next === editing.text.trim()) emit('cancel-edit');
    else emit('save-edit', next);
    return;
  }
  const text = draftText.value;
  if (!text.trim() && !media?.canSend) return;
  // Attachments still uploading would be left behind.
  if (media?.busy || (media?.drafts.length && !media.canSend)) return;
  lobby.outboxFor(conversation.id).enqueue(
    {
      text,
      attachmentIds: media?.readyIds ?? [],
      replyTo: replyTarget.value ? { messageId: replyTarget.value.id } : undefined
    },
    {
      attachments: media?.readyAttachments,
      reply: replyTarget.value ? quoteOf(replyTarget.value) : undefined,
      before: lobby.thread.messages
    }
  );
  typingNotifier.reset();
  draft.clear();
  // The uploaded images now belong to the message; the field starts afresh.
  media?.clearBound();
  replyTarget.value = null;
  await nextTick();
  // A phone keeps the keyboard as it was: the send button never takes focus.
  if (!portrait) focus();
}

// The quote of the sent reply, under the name the server gives its author.
function quoteOf(target: DirectMessage): ReplyTarget {
  const own = target.senderId === selfId && session.user;
  return replyQuote(
    target.id,
    { id: target.senderId, name: own ? displayNameOf(own) : peerName },
    target.body,
    replyVoice.value
  );
}

async function startVoice(): Promise<void> {
  emoji.close();
  const failure = await voice.start();
  if (failure) pushToast(failure, { variant: 'error' });
}

async function sendVoice(): Promise<void> {
  const reply = replyTarget.value ? { messageId: replyTarget.value.id } : undefined;
  const outbox = lobby.outboxFor(conversation.id);
  const result = await voice.send(
    (attachmentId, replyTo) => outbox.enqueue({ text: '', attachmentIds: [attachmentId], replyTo }),
    reply
  );
  // A recording that did not go out leaves the reply for the next message.
  if (result === 'sent' && replyTarget.value?.id === reply?.messageId) replyTarget.value = null;
  if (result === 'short') pushToast(t('Запись слишком короткая'));
}

async function stopVoice(): Promise<void> {
  if ((await voice.stop()) === 'short') pushToast(t('Запись слишком короткая'));
}

function onKeydown(event: KeyboardEvent): void {
  if (editing) {
    if (event.key === 'Escape') {
      event.preventDefault();
      emit('cancel-edit');
      return;
    }
    sendOrEditLast(event, { empty: false, send: () => void submit(), editLast: () => false });
    return;
  }
  sendOrEditLast(event, { empty: !draftText.value.trim(), send: () => void submit(), editLast: onEditLast });
}

const onPaste = (event: ClipboardEvent): Promise<void> =>
  pasteAttachments(editing ? null : media, event, (message) => pushToast(message, { variant: 'error' }));

// The field remembers its caret while the picker has focus, so the emoji
// lands where the person was writing, and the field takes focus back and
// reports the input as if it were typed.
function insertEmoji(value: string): void {
  input.value?.insertText(value);
}

/** A reply to a voice message: it has no text to quote. */
const replyVoice = computed(
  () => !replyTarget.value?.body && replyTarget.value?.attachments?.some((item) => item.voice)
);
</script>

<template>
  <div class="dm-composer" :class="{ 'phone-composer': portrait }" data-vr-part="composer" @paste="onPaste">
    <div class="dm-composer__row attachment-compose">
      <ComposerEditBar v-if="editing" :text="editing.text" @cancel="emit('cancel-edit')" />
      <ReplyTargetBar
        v-else-if="replyTarget"
        :target="{
          messageId: replyTarget.id,
          deleted: false,
          author: { id: replyTarget.senderId, name: replyTarget.senderId === selfId ? t('Вы') : peerName },
          text: replyTarget.body,
          voice: replyVoice || undefined
        }"
        :portrait="portrait"
        :on-jump="(messageId: string) => emit('jump', messageId)"
        @cancel="replyTarget = null"
      />
      <AttachmentComposer v-if="media && !editing" :store="media" />
      <VoiceRecorderBar
        v-if="recording"
        :store="voice"
        :portrait="portrait"
        @send="void sendVoice()"
        @stop="void stopVoice()"
        @delete="voice.discard()"
      />
      <div v-show="!recording" class="attachment-compose__controls">
        <AttachmentUploadControl
          v-if="media && !editing"
          :store="media"
          :portrait="portrait"
          :build-diagnostics="official ? buildSupportReport : undefined"
          @error="(message: string) => pushToast(message, { variant: 'error' })"
        />
        <div class="phone-composer__field">
          <EmojiComposer
            ref="input"
            v-model="fieldText"
            class="dm-composer__input"
            data-vr-part="composer-input"
            :maxlength="2000"
            markdown
            :placeholder="placeholder"
            :enterkeyhint="entersNewLine() ? 'enter' : 'send'"
            @keydown="onKeydown"
            @input="onInput"
            @focus="emoji.close()"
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
          :user-id="selfId"
          @pick="insertEmoji"
          @browse="typingNotifier.notify('emoji')"
        />
        <IconButton
          v-if="offersVoice"
          class="dm-composer__send"
          :pill="portrait"
          :label="t('Записать голосовое')"
          :tooltip-description="callActivity.active ? t('Недоступно во время звонка') : undefined"
          :disabled="callActivity.active"
          :size="portrait ? 44 : 32"
          @click="void startVoice()"
        >
          <Mic aria-hidden="true" />
        </IconButton>
        <IconButton
          v-else
          class="dm-composer__send"
          data-vr-part="composer-send"
          type="submit"
          :pill="portrait"
          :label="editing ? t('Сохранить') : t('Отправить')"
          :disabled="!canSubmit"
          :size="portrait ? 44 : 32"
          variant="primary"
          @mousedown.prevent
          @click="void submit()"
        >
          <Check v-if="editing" aria-hidden="true" />
          <ArrowUp v-else aria-hidden="true" />
        </IconButton>
      </div>
      <ComposerEmojiPanel
        v-if="portrait && emoji.open.value && !recording"
        :user-id="selfId"
        :height="emoji.height.value"
        @pick="emoji.insert"
        @browse="typingNotifier.notify('emoji')"
      />
    </div>
    <TypingIndicator :label="typingLabel" />
    <p v-if="official" class="dm-composer__disclaimer">
      {{ t('VoiceRoom никогда не просит пароли и коды.') }}
      <Button variant="plain" size="inline" :href="docsUrl('/account/support/')" target="_blank" rel="noreferrer">
        {{ t('Подробнее') }}
      </Button>
    </p>
  </div>
</template>
