<script setup lang="ts">
import { FileAttachment, IconButton, Progress, Pressable, OverlayPresence } from '@voiceroom/ui-kit/components';
import { t } from '@/shared/i18n';
import { Image as ImageIcon, RotateCcw, X } from '@lucide/vue';
import { computed, ref } from 'vue';
import { iconSm } from '@voiceroom/ui-kit/icon-defaults';
import { attachmentVariantUrl } from '@/api/attachments';
import AttachmentLightbox from './AttachmentLightbox.vue';
import type { AttachmentComposeStore } from './attachment-compose';

const { store, disabled } = defineProps<{ store: AttachmentComposeStore; disabled?: boolean }>();

type Draft = AttachmentComposeStore['drafts'][number];

const viewing = ref(-1);

function remove(draft: Draft): void {
  void store.remove(draft);
}

function progressLabel(draft: Draft): string {
  if (draft.kind === 'file') return t('Загрузка файла');
  if (draft.kind === 'diagnostics') return t('Загрузка диагностики');
  return draft.state === 'processing' ? t('Обработка изображения') : t('Загрузка изображения');
}

function canRetry(draft: Draft): boolean {
  if (draft.kind === 'diagnostics') return false;
  if (draft.kind === 'file') return draft.state === 'failed' && Boolean(draft.file);
  return Boolean(draft.error) || draft.state === 'failed';
}

function actionsDisabled(draft: Draft): boolean {
  return Boolean(disabled) || ((draft.kind === 'file' || draft.kind === 'diagnostics') && store.busy);
}

function draftSource(draft: Draft, variant: 'preview' | 'processed' = 'preview'): string {
  if (draft.state !== 'ready' && draft.previewUrl) return draft.previewUrl;
  return attachmentVariantUrl(draft.id, variant);
}

// The moment you most want a closer look at a pasted screenshot is before you
// send it, so a pending image opens in the same viewer a sent one does.
const viewable = computed(() =>
  store.drafts.filter(
    (draft) => (draft.kind ?? 'image') === 'image' && (Boolean(draft.previewUrl) || draft.state === 'ready')
  )
);
const items = computed(() =>
  viewable.value.map((draft) => ({ src: draftSource(draft, 'processed'), alt: draft.file?.name || t('Изображение') }))
);

function view(draft: Draft): void {
  const index = viewable.value.findIndex((candidate) => candidate.id === draft.id);
  if (index >= 0) viewing.value = index;
}
</script>

<template>
  <section v-if="store.drafts.length" class="attachment-composer" :aria-label="t('Вложения к сообщению')">
    <ol class="attachment-composer__list">
      <li
        v-for="(draft, index) in store.drafts"
        :key="draft.id"
        class="attachment-composer__draft"
        :class="`attachment-composer__draft--${draft.error ? 'failed' : draft.state}`"
      >
        <FileAttachment
          v-if="draft.kind === 'diagnostics' || draft.kind === 'file'"
          layout="tile"
          :kind="draft.kind"
          :name="draft.name ?? draft.file?.name ?? t(draft.kind === 'file' ? 'Файл' : 'Диагностика')"
          :bytes="draft.bytes ?? draft.file?.size ?? null"
          :mime-type="draft.mimeType ?? draft.file?.type"
          :url="
            draft.kind === 'diagnostics' && draft.state === 'ready' ? attachmentVariantUrl(draft.id, 'file') : undefined
          "
        />
        <template v-else>
          <Pressable
            v-if="draft.previewUrl || draft.state === 'ready'"
            class="attachment-composer__open"
            :aria-label="t('Открыть изображение {p0}', { p0: index + 1 })"
            @click="view(draft)"
          >
            <img :src="draftSource(draft)" :alt="draft.file?.name || t('Изображение {p0}', { p0: index + 1 })" />
          </Pressable>
          <span v-else class="attachment-composer__placeholder"><ImageIcon v-bind="iconSm" aria-hidden="true" /></span>
        </template>

        <Progress
          v-if="draft.state !== 'ready'"
          class="attachment-composer__loading"
          hide-label
          :hide-percent="draft.kind === 'file' || draft.kind === 'diagnostics'"
          :label="progressLabel(draft)"
          :value="
            draft.state === 'processing' && (draft.kind ?? 'image') === 'image'
              ? null
              : Math.round(draft.progress * 100)
          "
          :error="Boolean(draft.error) || draft.state === 'failed'"
        />

        <IconButton
          v-if="canRetry(draft)"
          class="attachment-composer__retry"
          :label="t('Повторить загрузку')"
          :aria-description="
            draft.error || t(draft.kind === 'file' ? 'Не удалось загрузить файл' : 'Не удалось обработать изображение')
          "
          :disabled="actionsDisabled(draft)"
          :size="28"
          variant="filled"
          @click="void store.retry(draft)"
        >
          <RotateCcw aria-hidden="true" />
        </IconButton>

        <IconButton
          class="attachment-composer__remove"
          :label="
            (draft.kind ?? 'image') === 'image' ? t('Удалить изображение {p0}', { p0: index + 1 }) : t('Удалить файл')
          "
          :disabled="actionsDisabled(draft)"
          :size="24"
          variant="filled"
          @click="remove(draft)"
        >
          <X aria-hidden="true" />
        </IconButton>
      </li>
    </ol>
  </section>
  <p v-if="store.lastError" class="attachment-composer__error" role="alert">{{ store.lastError }}</p>

  <OverlayPresence :show="viewing >= 0 && items.length > 0">
    <AttachmentLightbox v-if="viewing >= 0 && items.length" :items="items" :index="viewing" @close="viewing = -1" />
  </OverlayPresence>
</template>
