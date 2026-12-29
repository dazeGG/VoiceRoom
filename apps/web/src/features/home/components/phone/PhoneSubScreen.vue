<script setup lang="ts">
// One screen of the phone's stack: a header with the way up and the title, over a scrolling body.
import { IconButton } from '@voiceroom/ui-kit/components';
import { ChevronLeft } from '@lucide/vue';
import { t } from '@/shared/i18n';

defineProps<{ title: string }>();
const emit = defineEmits<{ back: [] }>();
defineSlots<{ default?(): unknown }>();
let start: { x: number; y: number; id: number } | undefined;

function startSwipe(event: TouchEvent): void {
  const touch = event.touches[0];
  start =
    touch && event.touches.length === 1 && touch.clientX <= 24
      ? { x: touch.clientX, y: touch.clientY, id: touch.identifier }
      : undefined;
}

function endSwipe(event: TouchEvent): void {
  const origin = start;
  start = undefined;
  if (!origin) return;
  const touch = Array.from(event.changedTouches).find(({ identifier }) => identifier === origin.id);
  if (!touch) return;
  const horizontal = touch.clientX - origin.x;
  if (horizontal >= 72 && horizontal > 2 * Math.abs(touch.clientY - origin.y)) emit('back');
}
</script>

<template>
  <div
    class="phone-sub__screen"
    @touchstart.passive="startSwipe"
    @touchend.passive="endSwipe"
    @touchcancel="start = undefined"
  >
    <header class="phone-sub__header">
      <IconButton :label="t('Назад')" :size="44" @click="emit('back')">
        <ChevronLeft aria-hidden="true" />
      </IconButton>
      <h1 class="phone-sub__title">{{ title }}</h1>
    </header>
    <div class="phone-sub__body">
      <slot />
    </div>
  </div>
</template>
