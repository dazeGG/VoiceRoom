<script setup lang="ts">
// The phone photo viewer: who sent the picture and when, a swipe sideways for
// the next one, a swipe down to close, and a reaction or a reply under it.
// Every swipe has a button too.
import { computed, ref } from 'vue';
import { ChevronLeft, ChevronRight, Download, Reply, X } from '@lucide/vue';
import { Dialog, IconButton } from '@voiceroom/ui-kit/components';
import { t } from '@/shared/i18n';
import Emoji from './Emoji.vue';

export interface PhotoViewerItem {
  id: string;
  messageId: string;
  src: string;
  downloadHref: string;
  sender: string;
  time: string;
}

const props = defineProps<{
  items: PhotoViewerItem[];
  /** The photo it opens on. */
  startId: string;
  quickReactions: readonly string[];
  /** The viewer's own reactions on the message of the shown photo. */
  reactionsOf: (messageId: string) => readonly string[];
  canReply: boolean;
}>();

const emit = defineEmits<{ close: []; reply: [messageId: string]; react: [messageId: string, emoji: string] }>();

const SWIPE_PX = 56;
const CLOSE_PX = 90;

const current = ref(
  Math.max(
    0,
    props.items.findIndex((item) => item.id === props.startId)
  )
);
const item = computed(() => props.items[Math.min(current.value, props.items.length - 1)]);
const drag = ref({ x: 0, y: 0 });
let origin: { x: number; y: number; id: number } | null = null;

function move(step: number): void {
  current.value = Math.min(props.items.length - 1, Math.max(0, current.value + step));
}

function start(event: PointerEvent): void {
  if (!event.isPrimary) {
    cancel();
    return;
  }
  origin = { x: event.clientX, y: event.clientY, id: event.pointerId };
}

function follow(event: PointerEvent): void {
  if (!origin || event.pointerId !== origin.id) return;
  const x = event.clientX - origin.x;
  const y = event.clientY - origin.y;
  drag.value = Math.abs(x) > Math.abs(y) ? { x, y: 0 } : { x: 0, y: Math.max(0, y) };
}

function end(event: PointerEvent): void {
  if (!origin || event.pointerId !== origin.id) return;
  const { x, y } = drag.value;
  cancel();
  if (y > CLOSE_PX) emit('close');
  else if (x < -SWIPE_PX) move(1);
  else if (x > SWIPE_PX) move(-1);
}

function cancel(): void {
  origin = null;
  drag.value = { x: 0, y: 0 };
}
</script>

<template>
  <Dialog
    v-if="item"
    open
    layout="media"
    size="full"
    trim="bare"
    :closable="false"
    :title="t('Изображение {p0} из {p1}', { p0: current + 1, p1: items.length })"
    initial-focus=".photo-viewer__close"
    @contextmenu.stop
    @keydown.left="move(-1)"
    @keydown.right="move(1)"
    @close="emit('close')"
  >
    <div class="photo-viewer">
      <header class="photo-viewer__header">
        <IconButton
          class="photo-viewer__close"
          :tooltip="false"
          :label="t('Закрыть просмотр')"
          :size="44"
          @click="emit('close')"
        >
          <X aria-hidden="true" />
        </IconButton>
        <div class="photo-viewer__who">
          <strong>{{ item.sender }}</strong>
          <span>{{ item.time }}</span>
        </div>
        <IconButton :tooltip="false" :label="t('Скачать')" :size="44" :href="item.downloadHref" download rel="external">
          <Download aria-hidden="true" />
        </IconButton>
      </header>

      <div
        class="photo-viewer__stage"
        @pointerdown="start"
        @pointermove="follow"
        @pointerup="end"
        @pointercancel="cancel"
      >
        <img
          class="photo-viewer__image"
          :src="item.src"
          alt=""
          draggable="false"
          :style="drag.x || drag.y ? { transform: `translate(${drag.x}px, ${drag.y}px)` } : undefined"
        />
      </div>

      <div v-if="items.length > 1" class="photo-viewer__pager">
        <IconButton
          :tooltip="false"
          :label="t('Предыдущее изображение')"
          :size="44"
          :disabled="current === 0"
          @click="move(-1)"
        >
          <ChevronLeft aria-hidden="true" />
        </IconButton>
        <span>{{ current + 1 }} / {{ items.length }}</span>
        <IconButton
          :tooltip="false"
          :label="t('Следующее изображение')"
          :size="44"
          :disabled="current >= items.length - 1"
          @click="move(1)"
        >
          <ChevronRight aria-hidden="true" />
        </IconButton>
      </div>

      <footer class="photo-viewer__footer">
        <div class="photo-viewer__reactions" role="group" :aria-label="t('Быстрые реакции')">
          <IconButton
            v-for="emoji in quickReactions"
            :key="emoji"
            :tooltip="false"
            :label="t('Реакция {p0}', { p0: emoji })"
            :aria-pressed="reactionsOf(item.messageId).includes(emoji)"
            :size="44"
            pill
            @click="emit('react', item.messageId, emoji)"
          >
            <Emoji :emoji="emoji" :size="26" decorative />
          </IconButton>
        </div>
        <IconButton
          v-if="canReply"
          :tooltip="false"
          :label="t('Ответить на фото')"
          :size="44"
          @click="emit('reply', item.messageId)"
        >
          <Reply aria-hidden="true" />
        </IconButton>
      </footer>
    </div>
  </Dialog>
</template>
