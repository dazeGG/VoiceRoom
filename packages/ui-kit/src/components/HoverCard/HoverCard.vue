<script setup lang="ts">
import OverlayExitContent from '../OverlayExitContent';
import { finishPresenceLeave, motionTime, useExitSnapshot, useVisualExit } from '../overlay-motion';
import {
  HoverCardContent,
  HoverCardPortal,
  HoverCardRoot,
  HoverCardTrigger,
  PopoverContent,
  PopoverPortal,
  PopoverRoot
} from 'reka-ui';
import { computed, shallowRef, useTemplateRef, watch } from 'vue';
import { overlayPortalTarget } from '../overlay-portal-target';
import type { HoverCardProps } from './types';

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<HoverCardProps>(), { side: 'bottom', align: 'start' });
defineSlots<{ trigger?(): unknown; default(): unknown }>();
const emit = defineEmits<{ escape: [] }>();

const open = defineModel<boolean>('open', { default: false });
const pressedTrigger = shallowRef<HTMLElement>();
const trigger = useTemplateRef<InstanceType<typeof HoverCardTrigger>>('trigger');
let restoredFocus = false;
const reference = computed(() => props.anchor ?? pressedTrigger.value);
const portalTarget = computed(() => overlayPortalTarget(reference.value ?? trigger.value?.$el));
const interactive = computed(() => props.pinned || Boolean(pressedTrigger.value));
const previewOpen = computed(() => open.value && !interactive.value);
const interactivePanel = useTemplateRef<HTMLElement>('interactivePanel');
const leaving = useVisualExit(
  () => open.value,
  () => motionTime(interactivePanel.value, 'animation')
);
watch([open, leaving], ([isOpen, isLeaving]) => {
  if (!isOpen && !isLeaving) pressedTrigger.value = undefined;
});

const label = useExitSnapshot(
  () => open.value,
  () => props.ariaLabel
);

function changePreview(value: boolean): void {
  if (interactive.value) return;
  if (value && (restoredFocus || window.matchMedia?.('(pointer: coarse)').matches)) return;
  open.value = value;
}

function handleFocus(): void {
  changePreview(true);
}

function activate(event: MouseEvent): void {
  if (props.preview || event.defaultPrevented || !(event.currentTarget instanceof HTMLElement)) return;
  if (pressedTrigger.value && open.value) {
    changeInteractive(false);
    return;
  }
  pressedTrigger.value = event.currentTarget;
  open.value = true;
}

function changeInteractive(value: boolean): void {
  open.value = value;
}

function closeAutoFocus(event: Event): void {
  event.preventDefault();
}

function onEscape(): void {
  const trigger = pressedTrigger.value;
  emit('escape');
  // Reka dismisses the panel after this event. Restore focus only for Escape.
  if (trigger && document.activeElement !== trigger) {
    queueMicrotask(() => {
      restoredFocus = true;
      trigger.focus();
    });
  }
}

function keepTriggerClick(event: CustomEvent<{ originalEvent: PointerEvent }>): void {
  const target = event.detail.originalEvent.target;
  if (target instanceof Node && pressedTrigger.value?.contains(target)) event.preventDefault();
}
</script>

<template>
  <HoverCardRoot :open="previewOpen" :open-delay="400" @update:open="changePreview">
    <HoverCardTrigger
      v-if="$slots.trigger"
      ref="trigger"
      as-child
      :aria-haspopup="preview ? undefined : 'dialog'"
      :aria-expanded="preview ? undefined : open"
      @focus="handleFocus"
      @blur="restoredFocus = false"
      @pointerenter="restoredFocus = false"
      @click="activate"
    >
      <slot name="trigger" />
    </HoverCardTrigger>
    <HoverCardPortal v-if="!interactive" :to="portalTarget">
      <HoverCardContent
        v-bind="{ 'data-vr-part': 'popover', ...$attrs, ...(anchor ? { reference: anchor } : {}) }"
        class="ui-hovercard"
        :class="{ 'ui-hovercard--leaving': !previewOpen }"
        :inert="!previewOpen"
        :side="side"
        :align="align"
        :side-offset="4"
        :collision-padding="8"
        role="dialog"
        :aria-label="label"
        @leave="finishPresenceLeave"
        @escape-key-down="onEscape"
      >
        <OverlayExitContent :open="previewOpen"><slot /></OverlayExitContent>
      </HoverCardContent>
    </HoverCardPortal>
  </HoverCardRoot>
  <PopoverRoot v-if="interactive" :open="open" :modal="false" @update:open="changeInteractive">
    <PopoverPortal :to="portalTarget">
      <PopoverContent
        v-bind="{ 'data-vr-part': 'popover', ...$attrs, ...(reference ? { reference } : {}) }"
        class="ui-hovercard"
        :class="{ 'ui-hovercard--leaving': !open }"
        :inert="!open"
        :side="side"
        :align="align"
        :side-offset="4"
        :collision-padding="8"
        :aria-label="label"
        as-child
        @leave="finishPresenceLeave"
        @close-auto-focus="closeAutoFocus"
        @escape-key-down="onEscape"
        @pointer-down-outside="keepTriggerClick"
      >
        <div ref="interactivePanel" :aria-labelledby="undefined">
          <OverlayExitContent :open="open"><slot /></OverlayExitContent>
        </div>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
