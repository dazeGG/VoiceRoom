<script setup lang="ts">
import OverlayExitContent from '../OverlayExitContent';
import { finishPresenceLeave, motionTime, useExitSnapshot, useVisualExit } from '../overlay-motion';
import { PopoverAnchor, PopoverContent, PopoverPortal, PopoverRoot } from 'reka-ui';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import { parsePlacement } from './popover-placement';
import type { PopoverCloseReason, PopoverContentState, PopoverProps, PopoverTriggerState } from './types';

const props = withDefaults(defineProps<PopoverProps>(), {
  placement: 'bottom-end',
  role: 'menu',
  ariaLabel: '',
  rootClass: '',
  panelClass: '',
  keepContentMounted: false,
  flip: false,
  floating: false
});

defineSlots<{
  trigger(state: PopoverTriggerState): unknown;
  content(state: PopoverContentState): unknown;
}>();

const open = defineModel<boolean>('open', { default: false });

const panelId = `popover-panel-${useId()}`;
const root = ref<HTMLElement | null>(null);
const panel = ref<HTMLElement | null>(null);

const axis = computed(() => parsePlacement(props.placement));

function toggle(): void {
  open.value = !open.value;
}

function focusTrigger(): void {
  const triggerEl = root.value?.querySelector(`[aria-controls="${panelId}"]`) ?? root.value?.firstElementChild;
  if (triggerEl instanceof HTMLElement) {
    queueMicrotask(() => triggerEl.focus());
  }
}

function close(restoreFocus = true): void {
  open.value = false;
  if (restoreFocus) focusTrigger();
}

function isInsidePopover(target: EventTarget | null): boolean {
  if (!(target instanceof Node)) return false;
  return Boolean(root.value?.contains(target) || panel.value?.contains(target));
}

// Reka reports every dismissal attempt, also from a force-mounted panel that is
// closed. A closed panel ignores them; the trigger and panel are inside.
function onDismissAttempt(reason: PopoverCloseReason, event: Event, target: EventTarget | null): void {
  if (!open.value || isInsidePopover(target) || props.onBeforeClose?.(reason) === false) {
    event.preventDefault();
  }
}

function dismissOnEscape(event: KeyboardEvent, insideDialog = false): void {
  if (!open.value || event.key !== 'Escape') return;
  const menu = event.target instanceof Element ? event.target.closest('[role="menu"]') : null;
  if (menu && menu !== panel.value && panel.value?.contains(menu)) return;
  if (insideDialog) {
    // Consume Escape before the enclosing modal can close.
    event.preventDefault();
    event.stopPropagation();
  }
  if (props.onBeforeClose?.('escape') === false) return;
  close();
}

// Reka gives Escape to the topmost layer only, even when it is not this popover.
function onWindowKeydown(event: KeyboardEvent): void {
  dismissOnEscape(event);
}

onMounted(() => window.addEventListener('keydown', onWindowKeydown));
onBeforeUnmount(() => window.removeEventListener('keydown', onWindowKeydown));

// Reka's auto focus only runs when the panel mounts, which a force-mounted
// panel does not do on open; focus is moved by the `open` watcher below.
function skipAutoFocus(event: Event): void {
  event.preventDefault();
}

watch(
  open,
  (isOpen) => {
    if (isOpen && props.role === 'menu') void nextTick(() => focusMenuItem(0));
  },
  { flush: 'post', immediate: true }
);

function menuItems(): HTMLElement[] {
  if (!panel.value || props.role !== 'menu') return [];
  return Array.from(panel.value.querySelectorAll<HTMLElement>('[role="menuitem"]')).filter((item) => {
    if (item.hasAttribute('disabled')) return false;
    if (item.getAttribute('aria-disabled') === 'true') return false;
    return item.tabIndex >= 0;
  });
}

function focusMenuItem(index: number): void {
  if (!open.value) return;
  const items = menuItems();
  if (items.length === 0) {
    panel.value?.focus();
    return;
  }
  items[(index + items.length) % items.length]?.focus();
}

function onPanelKeydown(event: KeyboardEvent): void {
  if (props.role === 'dialog') {
    dismissOnEscape(event, true);
    return;
  }
  if (props.role !== 'menu') return;
  const items = menuItems();
  if (items.length === 0) return;
  const currentIndex = items.findIndex((item) => item === document.activeElement);
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    focusMenuItem(currentIndex < 0 ? 0 : currentIndex + 1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    focusMenuItem(currentIndex < 0 ? items.length - 1 : currentIndex - 1);
  } else if (event.key === 'Home') {
    event.preventDefault();
    focusMenuItem(0);
  } else if (event.key === 'End') {
    event.preventDefault();
    focusMenuItem(items.length - 1);
  }
}

const triggerState = computed<PopoverTriggerState>(() => ({
  open: open.value,
  toggle,
  close,
  panelId
}));

const contentState = computed<PopoverContentState>(() => ({
  open: open.value,
  close
}));

const leaving = useVisualExit(
  () => open.value,
  () => (props.keepContentMounted ? motionTime(panel.value, 'animation') : 0)
);
const closedAndKept = computed(() => props.keepContentMounted && !open.value && !leaving.value);
// The panel keeps its look while it leaves, even if closing changed the caller's props.
const appearance = useExitSnapshot(
  () => open.value,
  () => ({ ...props })
);
</script>

<template>
  <PopoverRoot v-model:open="open" :modal="false">
    <PopoverAnchor as-child>
      <div ref="root" :class="['popover', rootClass]" :data-overlay-id="panelId">
        <slot name="trigger" v-bind="triggerState" />

        <!-- A panel that is not floating stays next to its trigger in the DOM, so Tab
             from the trigger enters it and a dialog's focus trap still contains it. -->
        <PopoverPortal :disabled="!floating" :force-mount="keepContentMounted">
          <PopoverContent
            as-child
            :force-mount="keepContentMounted"
            :side="axis.vertical"
            :align="axis.horizontal"
            :side-offset="10"
            :avoid-collisions="flip"
            :collision-padding="8"
            @open-auto-focus="skipAutoFocus"
            @close-auto-focus="skipAutoFocus"
            @escape-key-down="(event: KeyboardEvent) => event.preventDefault()"
            @pointer-down-outside="
              (event: CustomEvent<{ originalEvent: PointerEvent }>) =>
                onDismissAttempt('outside', event, event.detail.originalEvent.target)
            "
            @focus-outside="
              (event: CustomEvent<{ originalEvent: FocusEvent }>) =>
                onDismissAttempt('focusout', event, event.detail.originalEvent.target)
            "
          >
            <!-- The panel is our own element so the role and ids are ours; Reka puts
                 role="dialog" and an empty aria-labelledby on its content. -->
            <div
              :id="panelId"
              ref="panel"
              :class="[
                'ui-popover popover__panel',
                appearance.panelClass,
                {
                  'popover__panel--closed': closedAndKept,
                  'popover__panel--leaving': !open,
                  'popover__panel--floating': appearance.floating,
                  'popover__panel--flush': appearance.inset === 'flush',
                  'popover__panel--wide': appearance.width === 'wide'
                }
              ]"
              data-vr-part="popover"
              :data-overlay-id="panelId"
              :role="role"
              :aria-label="appearance.ariaLabel || appearance.title || undefined"
              :aria-labelledby="undefined"
              :aria-hidden="!open ? true : undefined"
              :inert="!open"
              :hidden="closedAndKept"
              tabindex="-1"
              @leave="finishPresenceLeave"
              @keydown="onPanelKeydown"
            >
              <!-- A kept panel that is closed and hidden stays live; only the exit is frozen. -->
              <OverlayExitContent :open="open || closedAndKept">
                <h2 v-if="title" class="ui-popover__title">{{ title }}</h2>
                <slot name="content" v-bind="contentState" />
              </OverlayExitContent>
            </div>
          </PopoverContent>
        </PopoverPortal>
      </div>
    </PopoverAnchor>
  </PopoverRoot>
</template>
