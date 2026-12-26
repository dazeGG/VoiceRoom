<script setup lang="ts">
import { ContextMenuContent, ContextMenuPortal, ContextMenuRoot, ContextMenuTrigger, ToolbarRoot } from 'reka-ui';
import { computed, nextTick, onBeforeUnmount, onMounted, provide, shallowRef, watch } from 'vue';
import { useSheetDrag } from '../gestures/use-sheet-drag';
import { provideMenu } from '../Menu/menu-parts';
import { overlayPortalTarget } from '../overlay-portal-target';
import MenuSeparator from '../MenuSeparator/MenuSeparator.vue';
import { contextMenuSheetKey } from './presentation';
import type { ContextMenuContentState, ContextMenuProps } from './types';

const EDGE_GAP = 8;

const props = defineProps<ContextMenuProps>();
const emit = defineEmits<{ close: [] }>();
defineSlots<{
  default(state: ContextMenuContentState): unknown;
  header?(state: ContextMenuContentState): unknown;
  /** Sheet only: the pressed item shown above the sheet. It is inert. */
  preview?(): unknown;
}>();

const portalTarget = computed(() => overlayPortalTarget(props.restoreFocus));
provideMenu('context', portalTarget);
const panel = shallowRef<HTMLElement | null>(null);
let restoreFocusOnClose = true;
const sheet = computed(() => props.presentation === 'sheet');
provide(contextMenuSheetKey, sheet);
const sheetDrag = useSheetDrag({ grip: '.ui-menu__grab', disabled: () => !sheet.value, close: () => close() });

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) restoreFocusOnClose = true;
    sheetDrag.stop();
  }
);

function close(shouldRestoreFocus = true): void {
  restoreFocusOnClose = shouldRestoreFocus;
  emit('close');
}

function onOpenAutoFocus(event: Event): void {
  event.preventDefault();
  void nextTick(() => {
    const first = panel.value?.querySelector<HTMLElement>(
      '[role="toolbar"] button:not([disabled]), :is([role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]):not([aria-disabled="true"])'
    );
    (first ?? panel.value)?.focus({ preventScroll: true });
  });
}

function onCloseAutoFocus(event: Event): void {
  event.preventDefault();
  if (restoreFocusOnClose) props.restoreFocus?.focus();
  restoreFocusOnClose = true;
}

function onInteractOutside(): void {
  restoreFocusOnClose = false;
}

function handleViewportChange(event: Event): void {
  // A sheet is not anchored to a point: a new message scrolling in or the
  // on-screen keyboard leaving must not take it away.
  if (sheet.value) return;
  if (event.target instanceof Element && event.target.closest('.ui-menu--panel')) return;
  if (!(event.target instanceof Node) || !panel.value?.contains(event.target)) {
    if (props.open) close();
  }
}

onMounted(() => {
  window.addEventListener('resize', handleViewportChange);
  window.addEventListener('scroll', handleViewportChange, { capture: true });
});

onBeforeUnmount(() => {
  window.removeEventListener('resize', handleViewportChange);
  window.removeEventListener('scroll', handleViewportChange, { capture: true });
});
</script>

<template>
  <ContextMenuRoot :open="open" :modal="sheet" @update:open="(value: boolean) => !value && close(restoreFocusOnClose)">
    <Teleport to="body">
      <ContextMenuTrigger
        class="ui-menu__anchor"
        :style="{ left: `${Math.max(EDGE_GAP, x)}px`, top: `${Math.max(EDGE_GAP, y)}px` }"
      />
    </Teleport>

    <ContextMenuPortal :to="portalTarget">
      <div v-if="sheet && open" class="ui-menu-backdrop" />
      <ContextMenuContent
        :key="`${x},${y}`"
        as-child
        :collision-padding="EDGE_GAP"
        :side-offset="0"
        side="bottom"
        sticky="always"
        prioritize-position
        loop
        @open-auto-focus="onOpenAutoFocus"
        @close-auto-focus="onCloseAutoFocus"
        @interact-outside="onInteractOutside"
      >
        <div
          ref="panel"
          :class="sheet ? 'ui-menu-sheet' : 'ui-menu ui-menu--panel'"
          :data-vr-part="sheet ? undefined : 'menu'"
          :aria-label="ariaLabel"
          @click.self="sheet && close()"
        >
          <div v-if="sheet && $slots.preview" class="ui-menu-sheet__preview" aria-hidden="true" @click.self="close()">
            <div inert><slot name="preview" /></div>
          </div>
          <div
            :class="sheet ? 'ui-menu ui-menu--sheet' : 'ui-menu__contents'"
            :data-vr-part="sheet ? 'menu' : undefined"
            :style="sheetDrag.style.value"
            @pointerdown="sheetDrag.pointerdown"
          >
            <div v-if="sheet" class="ui-menu__grab" aria-hidden="true" />
            <template v-if="$slots.header">
              <ToolbarRoot class="ui-menu__header" :aria-label="headerLabel" loop @keydown.esc.stop.prevent="close()">
                <slot name="header" :close="close" />
              </ToolbarRoot>
              <MenuSeparator />
            </template>
            <slot :close="close" />
          </div>
        </div>
      </ContextMenuContent>
    </ContextMenuPortal>
  </ContextMenuRoot>
</template>
