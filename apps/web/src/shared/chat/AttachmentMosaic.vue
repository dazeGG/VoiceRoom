<script setup lang="ts">
import { Pressable, OverlayPresence } from '@voiceroom/ui-kit/components';
import { t } from '@/shared/i18n';
import { computed, ref } from 'vue';
import type { Attachment } from '@voiceroom/shared/contracts/messages';
import { attachmentVariantUrl } from '@/api/attachments';
import AttachmentLightbox from './AttachmentLightbox.vue';

// A callback prop: without one the mosaic opens its own viewer.
const props = withDefaults(
  defineProps<{
    attachments?: Attachment[];
    onOpen?: ((attachmentId: string) => void) | undefined;
    /** Shown only: nothing in it takes a click or the focus. */
    inert?: boolean | undefined;
  }>(),
  { attachments: () => [], onOpen: undefined, inert: false }
);

const selected = ref(-1);
const ready = computed(() => props.attachments.filter((attachment) => attachment.state === 'ready'));
const items = computed(() =>
  ready.value.map((attachment) => ({
    src: attachmentVariantUrl(attachment.id, 'processed'),
    downloadHref: attachmentVariantUrl(attachment.id, 'processed', true),
    width: attachment.width ?? undefined,
    height: attachment.height ?? undefined
  }))
);

// The preview's longest side (PREVIEW_EDGE in the API's media-processing worker).
const PREVIEW_EDGE = 512;
/** The size the picture will have, so its row does not grow when it loads. */
function tileStyle({ width, height }: Attachment): Record<string, string> {
  if (!width || !height) return {};
  const scale = Math.min(1, PREVIEW_EDGE / Math.max(width, height));
  return {
    '--attachment-aspect': `${width}/${height}`,
    '--attachment-width': `${Math.round(width * scale)}px`
  };
}

function open(attachmentId: string): void {
  if (props.onOpen) props.onOpen(attachmentId);
  else selected.value = ready.value.findIndex((item) => item.id === attachmentId);
}
</script>

<template>
  <div
    v-if="attachments.length"
    class="attachment-mosaic"
    :inert="inert || undefined"
    :class="{
      'attachment-mosaic--single': attachments.length === 1,
      'attachment-mosaic--three': attachments.length === 3
    }"
  >
    <template v-for="(attachment, index) in attachments.slice(0, 4)" :key="attachment.id">
      <Pressable
        v-if="attachment.state === 'ready'"
        inset
        class="attachment-mosaic__tile"
        data-vr-part="attachment"
        :data-attachment-id="attachment.id"
        :aria-label="t('Открыть изображение {p0} из {p1}', { p0: index + 1, p1: attachments.length })"
        :style="tileStyle(attachment)"
        @click="open(attachment.id)"
      >
        <img
          class="attachment-mosaic__image"
          :src="attachment.url || attachmentVariantUrl(attachment.id, 'preview')"
          alt=""
          loading="lazy"
          :width="attachment.width ?? undefined"
          :height="attachment.height ?? undefined"
          decoding="async"
        />
      </Pressable>
      <div
        v-else
        class="attachment-mosaic__tile attachment-mosaic__unavailable"
        data-vr-part="attachment"
        role="img"
        :aria-label="t('Изображение недоступно')"
      >
        {{ t('Изображение недоступно') }}
      </div>
    </template>
  </div>

  <OverlayPresence :show="selected >= 0">
    <AttachmentLightbox v-if="selected >= 0" :items="items" :index="selected" @close="selected = -1" />
  </OverlayPresence>
</template>
