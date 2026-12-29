<script setup lang="ts">
import { Check, CircleAlert, Info, TriangleAlert, X } from '@lucide/vue';
import {
  ToastAction,
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastRoot,
  ToastTitle,
  ToastViewport
} from 'reka-ui';
import { computed, nextTick, onScopeDispose, reactive, shallowRef, watch, type ComponentPublicInstance } from 'vue';
import { motionTime } from '../overlay-motion';
import { t } from '../../i18n';
import type { ToastItem } from '@voiceroom/ui-kit/toast';
import Button from '../Button/Button.vue';
import IconButton from '../IconButton/IconButton.vue';
import type { ToastProps } from './types';

const props = defineProps<ToastProps>();
const defaultDuration = 5000;
const visibleToasts = computed(() => props.toasts.slice(0, 3));
const renderedToasts = shallowRef(visibleToasts.value);
const exits = reactive(new Map<string, ReturnType<typeof setTimeout>>());
const nodes = new Map<string, HTMLElement>();
const moves = new WeakMap<HTMLElement, Animation>();
const icons = { success: Check, danger: CircleAlert, warning: TriangleAlert, info: Info };
const escapeRequests = new Set<string>();

function tone(variant: ToastItem['variant']) {
  if (variant === 'error') return 'danger';
  return variant === 'default' || !variant ? 'info' : variant;
}

// Reka listens for Escape on window for every toast. Ignore those requests
// without cancelling the shared event, so the active dialog can still close.
function ignoreGlobalEscape(id: string): void {
  escapeRequests.add(id);
  queueMicrotask(() => escapeRequests.delete(id));
}

function toastNode(id: string, copy: Element | ComponentPublicInstance | null): void {
  const toast = copy instanceof HTMLElement ? copy.closest<HTMLElement>('.ui-toast') : null;
  if (toast) nodes.set(id, toast);
  else nodes.delete(id);
}

function startExit(id: string, notify: boolean): boolean {
  if (exits.has(id)) return true;
  const node = nodes.get(id) ?? null;
  const duration = motionTime(node, 'animation');
  if (!duration) return false;
  if (node) {
    if (node.contains(document.activeElement)) node.closest<HTMLElement>('.ui-toaststack')?.focus();
    node.inert = true;
  }
  exits.set(
    id,
    setTimeout(() => {
      if (notify && visibleToasts.value.some((toast) => toast.id === id)) props.onDismiss(id);
      void nextTick(() => {
        if (!visibleToasts.value.some((toast) => toast.id === id)) {
          renderedToasts.value = renderedToasts.value.filter((toast) => toast.id !== id);
        }
        if (node) node.inert = false;
        exits.delete(id);
      });
    }, duration + 16)
  );
  return true;
}

watch(visibleToasts, (visible) => {
  const next = [...visible];
  renderedToasts.value.forEach((toast, index) => {
    if (!visible.some((item) => item.id === toast.id) && startExit(toast.id, false)) next.splice(index, 0, toast);
  });
  renderedToasts.value = next;
});

watch(renderedToasts, async (_, __, onCleanup) => {
  const positions = new Map<HTMLElement, number>();
  for (const node of nodes.values()) {
    if (typeof node.animate === 'function' && motionTime(node, 'animation'))
      positions.set(node, node.getBoundingClientRect().top);
  }
  if (!positions.size) return;
  let stale = false;
  onCleanup(() => (stale = true));
  await nextTick();
  if (stale) return;
  for (const [node, top] of positions) {
    if (!node.isConnected) continue;
    moves.get(node)?.cancel();
    const distance = top - node.getBoundingClientRect().top;
    if (!distance) continue;
    const style = getComputedStyle(node);
    const easing = style.getPropertyValue('--ease-out').trim() || 'ease-out';
    moves.set(
      node,
      node.animate([{ transform: `translateY(${distance}px)` }, { transform: 'none' }], {
        duration: motionTime(node, 'animation'),
        easing
      })
    );
  }
});

onScopeDispose(() => {
  for (const timer of exits.values()) clearTimeout(timer);
});

function dismiss(id: string, open: boolean): void {
  if (!open && !escapeRequests.has(id) && !startExit(id, true)) props.onDismiss(id);
}

function dismissFocusedToast(event: KeyboardEvent, id: string): void {
  const target = event.currentTarget;
  if (target instanceof HTMLElement) target.closest<HTMLElement>('.ui-toaststack')?.focus();
  dismiss(id, false);
}
</script>

<template>
  <ToastProvider :duration="defaultDuration" :label="t('Уведомления')" disable-swipe>
    <ToastRoot
      v-for="toast in renderedToasts"
      :id="toast.id"
      :key="toast.id"
      v-slot="{ remaining, duration }"
      :class="['ui-toast', `ui-toast--${tone(toast.variant)}`, { 'ui-toast--leaving': exits.has(toast.id) }]"
      :aria-hidden="exits.has(toast.id) || undefined"
      data-vr-part="toast"
      :duration="toast.duration ?? defaultDuration"
      type="background"
      open
      @update:open="dismiss(toast.id, $event)"
      @escape-key-down="ignoreGlobalEscape(toast.id)"
      @keydown.esc.stop="dismissFocusedToast($event, toast.id)"
    >
      <span class="ui-toast__icon" aria-hidden="true"><component :is="icons[tone(toast.variant)]" /></span>
      <div :ref="(element) => toastNode(toast.id, element)" class="ui-toast__copy">
        <ToastTitle class="ui-toast__title"
          ><slot name="message" :message="toast.message">{{ toast.message }}</slot></ToastTitle
        >
        <ToastDescription v-if="toast.description" class="ui-toast__desc">{{ toast.description }}</ToastDescription>
      </div>
      <ToastAction v-if="toast.actions?.[0]" as-child :alt-text="toast.actions[0].label" :close-on-click="false">
        <Button class="ui-toast__action" variant="plain" size="sm" @click="toast.actions[0]?.onClick(toast.id)">
          {{ toast.actions[0].label }}
        </Button>
      </ToastAction>
      <ToastClose as-child>
        <IconButton class="ui-toast__close" :label="t('Закрыть уведомление')" :size="28" :tooltip="false">
          <X aria-hidden="true" />
        </IconButton>
      </ToastClose>
      <span
        v-if="duration > 0"
        class="ui-toast__progress"
        aria-hidden="true"
        :style="{ transform: `scaleX(${remaining / duration})` }"
      />
    </ToastRoot>
    <Teleport to="body">
      <ToastViewport
        :id="id"
        :class="['ui-toaststack', viewportClass]"
        role="list"
        :hotkey="['F8']"
        :label="(key) => `${t('Уведомления')} (${key})`"
      />
    </Teleport>
  </ToastProvider>
</template>
