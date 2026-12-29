<script setup lang="ts">
// A message that is still on its way (OutgoingMessages.vue), drawn with the
// parts, classes and order of MessageBubble: the server's copy then takes its
// place at the same height. Nothing in it can be opened or acted on that needs
// the message the server has not made yet.
import { computed } from 'vue';
import { FileAttachment } from '@voiceroom/ui-kit/components';
import { isRiskyFileName } from '@voiceroom/shared/contracts/media';
import type { Attachment } from '@voiceroom/shared/contracts/messages';
import { t } from '@/shared/i18n';
import { clockTime } from '@/shared/utils/date-format';
import AttachmentMosaic from './AttachmentMosaic.vue';
import MessageState from './MessageState.vue';
import type { OutgoingRow } from './outbox';
import ReplyPreview from './ReplyPreview.vue';
import StructuredMessageContent from './StructuredMessageContent.vue';

const props = defineProps<OutgoingRow>();

const images = computed(() => props.attachments.filter((attachment) => (attachment.kind ?? 'image') === 'image'));
const files = computed(() => props.attachments.filter((attachment) => (attachment.kind ?? 'image') !== 'image'));
const picturesFirst = computed(() => props.dm || props.phone);
const written = computed(() => Boolean(props.text.trim()));
// A desktop direct chat marks the message itself; a phone, beside the time.
const marked = computed(() => props.dm && !props.phone);
const state = computed(() => (props.failed ? 'failed' : 'sending'));

// A file that can run is downloaded after a warning, which the sent message gives.
const urlOf = (file: Attachment): string | null =>
  file.kind === 'file' && file.name && isRiskyFileName(file.name) ? null : file.url;
</script>

<template>
  <div
    class="outgoing-messages__message"
    :class="{
      'outgoing-messages__message--room': !dm,
      'phone-message phone-message--own phone-message--last': phone
    }"
  >
    <div :class="{ 'phone-message__press': phone }">
      <div class="message-bubble" :class="{ 'message-bubble--dm': dm }" data-vr-part="message">
        <div class="message-bubble__body" :class="{ 'message-bubble__body--dm': dm }">
          <ReplyPreview v-if="reply" :preview="reply" interactive inert />
          <AttachmentMosaic v-if="picturesFirst && images.length" :attachments="images" inert />
          <template v-for="file in files" :key="file.id">
            <FileAttachment
              v-if="file.kind === 'file' || (file.name && file.bytes !== null)"
              class="message-bubble__file"
              data-vr-part="attachment"
              preserve-extension
              :kind="file.kind === 'file' ? 'file' : 'diagnostics'"
              :name="file.name || t('Файл')"
              :bytes="file.bytes"
              :url="urlOf(file)"
              :mime-type="file.mimeType"
            />
          </template>
          <p v-if="uncopied" class="outgoing-messages__count">{{ t('Вложений:') }} {{ uncopied }}</p>
          <!-- A room message keeps this block, and its gap, without any text. -->
          <div v-if="!dm || written" class="outgoing-messages__content">
            <StructuredMessageContent :content="content" :fallback="text" /><span
              v-if="marked && written"
              class="message-bubble__state message-bubble__state--shown"
              :role="failed ? undefined : 'status'"
              ><MessageState :state="state"
            /></span>
          </div>
          <AttachmentMosaic v-if="!picturesFirst && images.length" :attachments="images" inert />
          <span v-if="phone" class="phone-message__meta">
            <time data-vr-part="message-time" :datetime="new Date(createdAt).toISOString()">{{
              clockTime(createdAt)
            }}</time>
            <!-- A sent room message shows only the time: a mark here would widen the bubble. -->
            <MessageState v-if="dm && !failed" state="sending" />
          </span>
        </div>
        <span
          v-if="marked && !written"
          class="message-bubble__state message-bubble__state--beside message-bubble__state--shown"
          :role="failed ? undefined : 'status'"
          ><MessageState :state="state"
        /></span>
      </div>
    </div>
  </div>
</template>
