<script setup lang="ts">
// The photos of a chat in the phone profile, newest first, page by page.
// Tapping one opens the chat at its message.
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { Button, Pressable } from '@voiceroom/ui-kit/components';
import type { DirectMediaItem } from '@voiceroom/shared/contracts/messages';
import { attachmentVariantUrl } from '@/api/attachments';
import { fetchDirectMedia } from '@/api/dm';
import { t } from '@/shared/i18n';
import { formatChatDayLabel } from '@/shared/utils/chat-date';

const { peerId } = defineProps<{ peerId: string }>();
const emit = defineEmits<{ open: [messageId: string] }>();

const items = shallowRef<DirectMediaItem[]>([]);
const cursor = ref<string | null>(null);
const loading = ref(false);
const error = ref('');
const abort = new AbortController();

async function load(): Promise<void> {
  if (loading.value) return;
  loading.value = true;
  error.value = '';
  try {
    const page = await fetchDirectMedia(peerId, { cursor: cursor.value ?? undefined, signal: abort.signal });
    items.value = [...items.value, ...page.items];
    cursor.value = page.nextCursor;
  } catch (cause) {
    if (!abort.signal.aborted) error.value = cause instanceof Error ? cause.message : t('Не удалось загрузить фото');
  } finally {
    loading.value = false;
  }
}

onMounted(() => void load());
onBeforeUnmount(() => abort.abort());
</script>

<template>
  <section v-if="items.length || error" class="dm-profile__photos" :aria-label="t('Фото из переписки')">
    <h3 class="dm-profile__label">{{ t('Фото из переписки') }}</h3>
    <ul v-if="items.length" class="dm-profile__grid">
      <li v-for="item in items" :key="item.attachment.id">
        <Pressable
          class="dm-profile__photo"
          inset
          :aria-label="t('Открыть сообщение с фото: {date}', { date: formatChatDayLabel(item.createdAt) })"
          @click="emit('open', item.messageId)"
        >
          <img
            class="dm-profile__photo-image"
            :src="item.attachment.url || attachmentVariantUrl(item.attachment.id, 'preview')"
            alt=""
            loading="lazy"
            decoding="async"
          />
        </Pressable>
      </li>
    </ul>
    <p v-if="error" class="dm-profile__hint" role="alert">{{ error }}</p>
    <Button v-if="cursor || error" variant="ghost" fill :disabled="loading" @click="void load()">
      {{ error ? t('Повторить') : t('Показать ещё') }}
    </Button>
  </section>
</template>
