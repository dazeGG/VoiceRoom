<script setup lang="ts">
import { Download, File as FileIcon, FileArchive, FileAudio, FileImage, FileText, FileVideo } from '@lucide/vue';
import { computed } from 'vue';
import { t } from '../../i18n';
import IconButton from '../IconButton/IconButton.vue';

const props = withDefaults(
  defineProps<{
    name: string;
    bytes: number | null;
    url?: string | null | undefined;
    kind?: 'diagnostics' | 'file';
    layout?: 'row' | 'tile';
    preserveExtension?: boolean;
    mimeType?: string | null | undefined;
    onDownload?: (() => void) | undefined;
  }>(),
  { kind: 'diagnostics', layout: 'row', url: null, mimeType: null, onDownload: undefined }
);

const tile = computed(() => props.layout === 'tile');
const caption = computed(() => {
  const { bytes, kind } = props;
  if (kind === 'diagnostics' && bytes !== null) {
    return bytes < 1024
      ? t('Диагностика · {size} Б', { size: bytes })
      : t('Диагностика · {size} КБ', { size: Math.round(bytes / 1024) });
  }
  if (bytes === null) return t('Файл');
  if (bytes < 1024) return t('{size} Б', { size: bytes });
  if (bytes < 1024 ** 2) return t('{size} КБ', { size: Math.round(bytes / 1024) });
  return t('{size} МБ', { size: Math.round((bytes / 1024 ** 2) * 10) / 10 });
});

const extensionStart = computed(() => {
  const dot = props.name.lastIndexOf('.');
  return dot > 0 && dot < props.name.length - 1 ? dot : props.name.length;
});
const extension = computed(() => props.name.slice(extensionStart.value));
const fileIcon = computed(() => {
  if (props.kind === 'diagnostics') return FileText;
  const suffix = extension.value.toLowerCase();
  const mime = props.mimeType?.toLowerCase() ?? '';
  if (/^\.(zip|7z|rar|tar|gz|bz2|xz|zst|tgz|cab)$/.test(suffix) || /zip|rar|compressed|archive|tar$/.test(mime))
    return FileArchive;
  if (mime.startsWith('audio/') || /^\.(mp3|wav|flac|m4a|aac|ogg|opus)$/.test(suffix)) return FileAudio;
  if (mime.startsWith('video/') || /^\.(mp4|mov|mkv|avi|webm|m4v)$/.test(suffix)) return FileVideo;
  if (mime.startsWith('image/') || /^\.(png|jpe?g|gif|webp|tiff?|avif|heif|heic|svg|bmp|ico)$/.test(suffix))
    return FileImage;
  if (
    mime.startsWith('text/') ||
    /pdf|msword|ms-excel|ms-powerpoint|officedocument|opendocument/.test(mime) ||
    /^\.(pdf|docx?|xlsx?|pptx?|od[stp]|rtf|txt|md|csv)$/.test(suffix)
  )
    return FileText;
  return FileIcon;
});
</script>

<template>
  <div
    class="ui-file-attachment"
    :class="{ 'ui-file-attachment--tile': tile }"
    :role="tile ? 'group' : undefined"
    :aria-label="tile ? name : undefined"
  >
    <span class="ui-file-attachment__icon" aria-hidden="true"><component :is="fileIcon" /></span>
    <span class="ui-file-attachment__text" :aria-hidden="tile || undefined">
      <span v-if="tile && extension" class="ui-file-attachment__type">{{ extension.slice(1).toUpperCase() }}</span>
      <span
        v-if="tile || kind === 'file' || preserveExtension"
        class="ui-file-attachment__name ui-file-attachment__name--split"
        :title="name"
        ><span class="ui-file-attachment__stem">{{ name.slice(0, extensionStart) }}</span
        ><span class="ui-file-attachment__extension">{{ extension }}</span></span
      >
      <span v-else class="ui-file-attachment__name" :title="name">{{ name }}</span>
      <span v-if="!tile" class="ui-file-attachment__caption">{{ caption }}</span>
    </span>
    <IconButton
      v-if="url"
      :class="{ 'ui-file-attachment__tile-download': tile }"
      v-bind="onDownload ? {} : { href: url, download: name }"
      :label="t('Скачать файл')"
      :aria-description="kind === 'file' ? name : undefined"
      :size="tile ? 24 : 32"
      @click="onDownload?.()"
    >
      <Download aria-hidden="true" />
    </IconButton>
    <slot name="actions" />
  </div>
</template>
