<script setup lang="ts">
// One message of a chat thread: the row that takes the context menu, and in
// it the reply quote, attachments, text, link preview, reactions and hover
// actions, or the editor while the message is being edited. Shared by the
// room and direct chats; `variant` picks the surrounding chat's class names
// and part order (a direct message shows its pictures above its text), the
// `content` slot renders the text, and `card` replaces every part for a
// message that is a card of its own (a direct-message invitation). `phone`
// turns the row into the content of a phone bubble.
import { computed, nextTick, ref, shallowRef, useTemplateRef } from 'vue';
import { Button, Dialog, FileAttachment, Pressable } from '@voiceroom/ui-kit/components';
import { isRiskyFileName } from '@voiceroom/shared/contracts/media';
import type { Attachment } from '@voiceroom/shared/contracts/messages';
import type { RoomMessageContentV1 } from '@voiceroom/shared/room-message-content';
import ThemeCard from '@/shared/theme/ThemeCard.vue';
import { themeMessage, type ThemeMessage } from '@/shared/theme/theme-message';
import type { LinkPreview } from '@voiceroom/shared/link-preview';
import { t } from '@/shared/i18n';
import AttachmentMosaic from './AttachmentMosaic.vue';
import LinkPreviewCard from './LinkPreviewCard.vue';
import MessageEditor from './MessageEditor.vue';
import MessageHoverActions from './MessageHoverActions.vue';
import ReactionSummary from './ReactionSummary.vue';
import type { ReactionStore } from './reaction-store';
import ReplyPreview from './ReplyPreview.vue';
import type { ReplyTarget } from './reply-store';
import VoiceMessage from './VoiceMessage.vue';

const props = withDefaults(
  defineProps<{
    message: {
      id: string;
      replyPreview?: ReplyTarget | undefined;
      attachments?: Attachment[] | undefined;
      linkPreview?: LinkPreview | undefined;
      content?: RoomMessageContentV1 | null | undefined;
    };
    /** Who wrote it, for the card of a theme code in the text. */
    author: { name: string; own: boolean };
    /** The plain text the editor starts from. */
    text: string;
    variant: 'chat-msg' | 'dm-msg';
    /** The longest text the editor accepts. */
    maxlength: number;
    /** The first message of its author's run. */
    first: boolean;
    editing: boolean;
    /** The context menu is open on this message. */
    menuOpen: boolean;
    mentionsMe?: boolean;
    /** A phone bubble: no hover actions, and the menu is opened by the row around it (long press). */
    phone?: boolean;
    reactions: ReactionStore;
    /** The viewer; without one the reactions are shown but cannot be changed. */
    userId: string | undefined;
    /** Saves the edited text; rejects when the server refuses, and the editor stays open. */
    onSaveEdit: (text: string) => Promise<void>;
  }>(),
  { mentionsMe: false, phone: false }
);

const emit = defineEmits<{
  menu: [event: MouseEvent];
  /** A photo was tapped; phones open their own viewer for it. */
  openPhoto: [attachmentId: string];
  jump: [messageId: string];
  reply: [];
  copy: [];
  closeEdit: [];
}>();

defineSlots<{
  /** The message text to show: a theme code that has a card is taken out. */
  content(props: { shown: ThemeMessage }): unknown;
  card?(): unknown;
  /** Above the message, inside its bubble: the author's name. */
  header?(): unknown;
  /** After the content: the time and the state of the message. */
  footer?(): unknown;
  /**
   * How far an own message got, on a desktop: in the corner of a voice card, or beside a message
   * that has no text. A text takes it on its last line, in the `content` slot.
   */
  state?(): unknown;
}>();

const shown = computed(() => themeMessage(props.text, props.message.content));
const dm = computed(() => props.variant === 'dm-msg');
const images = computed(() =>
  props.message.attachments?.filter((attachment) => (attachment.kind ?? 'image') === 'image')
);
const voices = computed(() => props.message.attachments?.filter((attachment) => attachment.voice));
const files = computed(() =>
  props.message.attachments?.filter(
    (attachment) => !attachment.voice && (attachment.kind === 'diagnostics' || attachment.kind === 'file')
  )
);
const picturesFirst = computed(() => dm.value || props.phone);
const downloadWarning = shallowRef<Attachment | null>(null);

// The hover actions are most of a message's elements and components, and a
// thread shows hundreds of messages. They are built when the row is first
// pointed at, focused or given a menu, and stay after that. Until then one
// plain button holds their place in the Tab order.
const row = useTemplateRef<HTMLElement>('row');
const touched = ref(false);
const actionsBuilt = computed(() => touched.value || props.menuOpen);

async function enterActions(): Promise<void> {
  touched.value = true;
  await nextTick();
  row.value?.querySelector<HTMLElement>('.message-hover-actions button')?.focus();
}

function downloadHandler(file: Attachment): (() => void) | undefined {
  if (file.kind === 'file' && file.name && isRiskyFileName(file.name)) {
    return () => (downloadWarning.value = file);
  }
}
</script>

<template>
  <div
    ref="row"
    class="message-bubble"
    :class="{
      'message-bubble--dm': dm,
      'message-bubble--first': first,
      'message-bubble--context': menuOpen,
      'message-bubble--mentions-me': mentionsMe
    }"
    data-vr-part="message"
    :data-vr-state="mentionsMe ? 'mention' : undefined"
    :data-message-id="message.id"
    @contextmenu="!phone && emit('menu', $event)"
    @pointerenter="touched = true"
  >
    <template v-if="$slots.card">
      <slot name="card" />
      <span v-if="$slots.state" class="message-bubble__state message-bubble__state--beside"><slot name="state" /></span>
      <slot name="footer" />
    </template>
    <MessageEditor
      v-else-if="editing"
      :text="text"
      :variant="variant"
      :maxlength="maxlength"
      :on-save="onSaveEdit"
      @close="emit('closeEdit')"
    />
    <template v-else>
      <div class="message-bubble__body" :class="{ 'message-bubble__body--dm': dm }">
        <slot name="header" />
        <ReplyPreview
          v-if="message.replyPreview"
          :preview="message.replyPreview"
          interactive
          @jump="(messageId: string) => emit('jump', messageId)"
        />
        <AttachmentMosaic
          v-if="picturesFirst && images?.length"
          :attachments="images"
          :on-open="phone && dm ? (attachmentId: string) => emit('openPhoto', attachmentId) : undefined"
        />
        <VoiceMessage
          v-for="(voice, index) in voices"
          :key="voice.id"
          :attachment="voice"
          :own="author.own"
          :message-id="message.id"
          :phone="phone"
        >
          <template v-if="$slots.state && index === voices!.length - 1" #state><slot name="state" /></template>
        </VoiceMessage>
        <template v-for="file in files" :key="file.id">
          <FileAttachment
            v-if="file.kind === 'file' || (file.name && file.bytes !== null)"
            class="message-bubble__file"
            data-vr-part="attachment"
            preserve-extension
            :kind="file.kind === 'file' ? 'file' : 'diagnostics'"
            :name="file.name || t('Файл')"
            :bytes="file.bytes"
            :url="file.url"
            :mime-type="file.mimeType"
            :on-download="downloadHandler(file)"
          />
        </template>
        <slot name="content" :shown="shown" />
        <ThemeCard v-if="shown.match" :match="shown.match" :author-name="author.name" :own="author.own" />
        <LinkPreviewCard v-if="message.linkPreview" :preview="message.linkPreview" />
        <AttachmentMosaic v-if="!picturesFirst && images?.length" :attachments="images" />
        <slot v-if="phone" name="footer" />
        <ReactionSummary :store="reactions" :message-id="message.id" :can-mutate="Boolean(userId)" />
        <slot v-if="!phone" name="footer" />
      </div>
      <span
        v-if="$slots.state && !voices?.length && !shown.text.trim()"
        class="message-bubble__state message-bubble__state--beside"
        ><slot name="state"
      /></span>
      <Pressable
        v-if="!phone && !actionsBuilt"
        display="inline"
        class="message-bubble__actions-entry"
        :aria-label="t('Действия с сообщением')"
        @focus="enterActions"
        @click="enterActions"
      />
      <MessageHoverActions
        v-else-if="!phone"
        :reaction-store="userId ? reactions : undefined"
        :message-id="message.id"
        :user-id="userId"
        :on-reply="() => emit('reply')"
        @copy="emit('copy')"
        @more="(event: MouseEvent) => emit('menu', event)"
      />
    </template>
  </div>
  <Dialog
    v-if="files?.length"
    :open="Boolean(downloadWarning)"
    :title="t('Скачать файл')"
    :description="
      t('Этот файл может запустить программу на вашем компьютере. Скачивайте, только если доверяете отправителю.')
    "
    size="sm"
    :closable="false"
    @close="downloadWarning = null"
  >
    <template #footer>
      <Button data-dialog-initial-focus @click="downloadWarning = null">{{ t('Отмена') }}</Button>
      <Button
        v-if="downloadWarning?.url"
        variant="primary"
        :href="downloadWarning.url"
        :download="downloadWarning.name ?? ''"
        @click="downloadWarning = null"
      >
        {{ t('Скачать') }}
      </Button>
    </template>
  </Dialog>
</template>
