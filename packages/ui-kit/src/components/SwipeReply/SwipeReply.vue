<script setup lang="ts">
import { ref } from 'vue';
import { useHorizontalDrag } from '../gestures/use-horizontal-drag';
import type { SwipeReplyProps } from './types';

const TRIGGER_DISTANCE = 48;
const MAX_DISTANCE = 72;
// The system back gesture starts at the screen edge.
const EDGE = 24;

const props = defineProps<SwipeReplyProps>();
const emit = defineEmits<{ trigger: [] }>();
defineSlots<{ default(): unknown; icon(): unknown }>();

const offset = ref(0);

function scrollsSideways(target: EventTarget | null, root: EventTarget | null): boolean {
  for (let node = target; node instanceof Element && node !== root; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth && /auto|scroll/.test(getComputedStyle(node).overflowX)) return true;
  }
  return false;
}

const drag = useHorizontalDrag({
  accepts: (event) => !props.disabled && event.clientX >= EDGE && !scrollsSideways(event.target, event.currentTarget),
  direction: (sign) => sign < 0,
  move(dx) {
    offset.value = Math.min(MAX_DISTANCE, Math.max(0, -dx));
  },
  end(_dx, cancelled) {
    const reached = offset.value > TRIGGER_DISTANCE;
    offset.value = 0;
    if (reached && !cancelled) emit('trigger');
  }
});
</script>

<template>
  <div
    class="ui-swipe-reply"
    :class="{ 'ui-swipe-reply--dragging': offset > 0 }"
    @pointerdown="drag.pointerdown"
    @click.capture="drag.clickCapture"
  >
    <div class="ui-swipe-reply__content" :style="offset ? { transform: `translateX(${-offset}px)` } : undefined">
      <slot />
    </div>
    <span
      v-if="offset > 0"
      class="ui-swipe-reply__mark"
      :class="{ 'ui-swipe-reply__mark--armed': offset > 48 }"
      :style="{ opacity: Math.min(1, offset / 48) }"
      aria-hidden="true"
    >
      <slot name="icon" />
    </span>
  </div>
</template>
