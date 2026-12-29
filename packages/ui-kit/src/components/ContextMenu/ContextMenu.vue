<script setup lang="ts">
import OverlayExitContent from '../OverlayExitContent';
import { ContextMenuContent, ContextMenuPortal, ContextMenuRoot, ContextMenuTrigger, ToolbarRoot } from 'reka-ui';
import { computed, nextTick, onBeforeUnmount, onMounted, provide, shallowRef, useTemplateRef, watch } from 'vue';
import { useSheetDrag } from '../gestures/use-sheet-drag';
import { finishPresenceLeave, motionTime, useExitSnapshot, useOverlayOpen, useVisualExit } from '../overlay-motion';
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

const panel = shallowRef<HTMLElement | null>(null);
const backdrop = useTemplateRef<HTMLElement>('backdrop');
const isOpen = useOverlayOpen(
  () => props.open,
  () => Math.max(motionTime(panel.value, 'animation'), motionTime(backdrop.value, 'transition'))
);
const appearance = useExitSnapshot(
  () => isOpen.value,
  () => ({ ...props })
);
const portalTarget = computed(() => overlayPortalTarget(appearance.value.restoreFocus));
provideMenu('context', portalTarget);
let restoreFocusOnClose = true;
let focusReturned = false;
const sheet = computed(() => appearance.value.presentation === 'sheet');
provide(contextMenuSheetKey, sheet);
const sheetDrag = useSheetDrag({
  grip: '.ui-menu__grab',
  open: () => isOpen.value,
  disabled: () => !sheet.value,
  close: () => close()
});
const leaving = useVisualExit(
  () => isOpen.value,
  () => motionTime(backdrop.value, 'transition')
);

watch(isOpen, (open) => {
  focusReturned = false;
  if (open) restoreFocusOnClose = true;
  // Reka gives focus back only once the exit animation ends, too late for an inert panel.
  else if (restoreFocusOnClose && motionTime(panel.value, 'animation')) {
    focusReturned = true;
    appearance.value.restoreFocus?.focus();
  }
  sheetDrag.onOpenChange(open);
});

function close(shouldRestoreFocus = true): void {
  if (!isOpen.value) return;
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
  if (restoreFocusOnClose && !focusReturned) appearance.value.restoreFocus?.focus();
  restoreFocusOnClose = true;
  focusReturned = false;
}

function onInteractOutside(): void {
  if (isOpen.value) restoreFocusOnClose = false;
}

function handleViewportChange(event: Event): void {
  // A sheet is not anchored to a point: a new message scrolling in or the
  // on-screen keyboard leaving must not take it away.
  if (sheet.value) return;
  if (event.target instanceof Element && event.target.closest('.ui-menu--panel')) return;
  if (!(event.target instanceof Node) || !panel.value?.contains(event.target)) {
    if (isOpen.value) close();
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
  <ContextMenuRoot
    :open="isOpen"
    :modal="sheet"
    @update:open="(value: boolean) => !value && close(restoreFocusOnClose)"
  >
    <Teleport to="body">
      <ContextMenuTrigger
        class="ui-menu__anchor"
        :style="{ left: `${Math.max(EDGE_GAP, appearance.x)}px`, top: `${Math.max(EDGE_GAP, appearance.y)}px` }"
      />
    </Teleport>

    <ContextMenuPortal :to="portalTarget">
      <div
        v-if="sheet && (isOpen || leaving)"
        ref="backdrop"
        class="ui-menu-backdrop"
        :class="{ 'ui-menu-backdrop--leaving': !isOpen }"
      />
      <ContextMenuContent
        :key="`${appearance.x},${appearance.y}`"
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
          :class="[
            sheet ? 'ui-menu-sheet' : 'ui-menu ui-menu--panel',
            !isOpen && (sheet ? 'ui-menu-sheet--leaving' : 'ui-menu--leaving')
          ]"
          :data-vr-part="sheet ? undefined : 'menu'"
          :aria-label="appearance.ariaLabel"
          :inert="!isOpen"
          :style="sheetDrag.style.value"
          @leave="finishPresenceLeave"
          @pointerdown="sheetDrag.pointerdown"
          @click.self="sheet && close()"
        >
          <OverlayExitContent :open="isOpen">
            <div v-if="sheet && $slots.preview" class="ui-menu-sheet__preview" aria-hidden="true" @click.self="close()">
              <div inert><slot name="preview" /></div>
            </div>
            <div
              :class="sheet ? 'ui-menu ui-menu--sheet' : 'ui-menu__contents'"
              :data-vr-part="sheet ? 'menu' : undefined"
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
          </OverlayExitContent>
        </div>
      </ContextMenuContent>
    </ContextMenuPortal>
  </ContextMenuRoot>
</template>
