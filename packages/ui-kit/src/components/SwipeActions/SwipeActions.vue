<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue';
import { useHorizontalDrag } from '../gestures/use-horizontal-drag';
import Pressable from '../Pressable/Pressable.vue';
import type { SwipeActionsProps } from './types';

// Keep in step with `.ui-swipe-actions__action` in the partial.
const ACTION_WIDTH = 76;
const OPEN_DISTANCE = 60;

const props = defineProps<SwipeActionsProps>();
const open = defineModel<boolean>('open', { default: false });
const emit = defineEmits<{ select: [id: string] }>();
defineSlots<{ default(): unknown }>();

const root = useTemplateRef<HTMLElement>('root');
const offset = ref<number | null>(null);
// A list has a row of these per item, so the actions are built at the first use and
// then kept: they are still needed while they slide away.
const built = ref(open.value);
const width = computed(() => props.actions.length * ACTION_WIDTH);
const shift = computed(() => offset.value ?? (open.value ? width.value : 0));

const drag = useHorizontalDrag({
  accepts: () => !props.disabled,
  direction: (sign) => sign < 0 || open.value,
  move(dx) {
    built.value = true;
    offset.value = Math.min(width.value, Math.max(0, (open.value ? width.value : 0) - dx));
  },
  end(dx, cancelled) {
    offset.value = null;
    if (cancelled) return;
    open.value = open.value ? dx <= OPEN_DISTANCE : -dx > OPEN_DISTANCE;
  }
});

function onContentClick(event: MouseEvent): void {
  if (drag.clickCapture(event) || !open.value) return;
  // A tap on the shifted row only puts it back.
  event.preventDefault();
  event.stopImmediatePropagation();
  open.value = false;
}

function onOutside(event: Event): void {
  if (event.target instanceof Node && root.value?.contains(event.target)) return;
  open.value = false;
}

function unlisten(): void {
  document.removeEventListener('pointerdown', onOutside, true);
  window.removeEventListener('scroll', onOutside, true);
}

watch(
  open,
  (isOpen) => {
    unlisten();
    if (!isOpen) return;
    built.value = true;
    document.addEventListener('pointerdown', onOutside, true);
    window.addEventListener('scroll', onOutside, true);
  },
  { immediate: true }
);
onBeforeUnmount(unlisten);

function select(id: string): void {
  open.value = false;
  emit('select', id);
}
</script>

<template>
  <div
    ref="root"
    class="ui-swipe-actions"
    :class="{ 'ui-swipe-actions--dragging': offset !== null }"
    @pointerdown="drag.pointerdown"
  >
    <div
      class="ui-swipe-actions__content"
      :style="shift ? { transform: `translateX(${-shift}px)` } : undefined"
      @click.capture="onContentClick"
    >
      <slot />
    </div>
    <div
      class="ui-swipe-actions__actions"
      :inert="open ? undefined : true"
      :style="{ transform: `translateX(${width - shift}px)` }"
    >
      <Pressable
        v-for="action in built ? actions : []"
        :key="action.id"
        class="ui-swipe-actions__action"
        :class="{ 'ui-swipe-actions__action--danger': action.tone === 'danger' }"
        inset
        @click="select(action.id)"
      >
        <component :is="action.icon" aria-hidden="true" />
        <span>{{ action.label }}</span>
      </Pressable>
    </div>
  </div>
</template>
