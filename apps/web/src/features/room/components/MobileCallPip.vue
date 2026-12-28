<script setup lang="ts">
// The small picture of a call between two people. It can be dragged to any
// corner; a tap grows my own picture to show the camera switch, a second tap
// puts me full screen, and a tap on the other person swaps straight back.
import { computed, nextTick, onBeforeUnmount, ref } from 'vue';
import { nearestCorner, type PipCorner } from '@/features/room/mobile-call-layout';
import { useMobileCallUiStore, type MobileCallScene } from '@/features/room/mobile-call-ui.store';
import { useRoomUiStore } from '@/features/room/room-ui.store';
import MobileCallTile from './MobileCallTile.vue';
import MobileCameraFlip from './MobileCameraFlip.vue';

const props = defineProps<{ scene: Extract<MobileCallScene, { kind: 'duo' }>; corner: PipCorner }>();

const mobileCall = useMobileCallUiStore();
const roomUi = useRoomUiStore();

/** Past this many pixels a touch is a drag, not a tap: a finger wobbles a few on its own. */
const DRAG_THRESHOLD_PX = 10;
const SNAP_DURATION_MS = 180;

/** The shape before there is a known camera picture: an upright phone frame. */
const AVATAR_RATIO = 100 / 178;
const ratio = ref(AVATAR_RATIO);
let lastFrameRatio = AVATAR_RATIO;
let snapTimer: number | undefined;
onBeforeUnmount(() => window.clearTimeout(snapTimer));

const box = ref<HTMLElement>();
const dragging = ref(false);
const offsetX = ref(0);
const offsetY = ref(0);
let start: { x: number; y: number; id: number; offsetX: number; offsetY: number } | null = null;
// The click that ends a drag must not count as a tap.
let dragged = false;

const participant = computed(() => props.scene.pip);

function followFrame(next: number | null): void {
  if (next === null) return;
  lastFrameRatio = Math.min(Math.max(next, 1 / 3), 3);
  if (!dragging.value && snapTimer === undefined) ratio.value = lastFrameRatio;
}

const expanded = computed(() => props.scene.pipExpanded);
const canFlip = computed(() => expanded.value && Boolean(participant.value.cameraStream));

function handlePointerDown(event: PointerEvent): void {
  // The stage underneath would take this touch as a tap on the big picture.
  event.stopPropagation();
  mobileCall.restartChromeTimer(() => roomUi.chatOpen);
  const element = box.value;
  if (event.button !== 0 || !element || (start && start.id !== event.pointerId)) return;
  const rect = element.getBoundingClientRect();
  const area = element.parentElement?.getBoundingClientRect();
  start = {
    x: event.clientX,
    y: event.clientY,
    id: event.pointerId,
    offsetX: area ? rect.left - area.left - element.offsetLeft : 0,
    offsetY: area ? rect.top - area.top - element.offsetTop : 0
  };
  dragged = false;
}

function handlePointerMove(event: PointerEvent): void {
  if (!start || event.pointerId !== start.id) return;
  // A mouse let go outside the box never sent its pointerup here.
  if (event.pointerType === 'mouse' && event.buttons === 0) {
    handlePointerCancel();
    return;
  }
  const x = event.clientX - start.x;
  const y = event.clientY - start.y;
  if (!dragging.value && Math.hypot(x, y) <= DRAG_THRESHOLD_PX) return;
  // Captured only once it is a drag: a captured tap would send its click to
  // this box instead of the tile, and the tap would be lost.
  if (!dragging.value) box.value?.setPointerCapture?.(event.pointerId);
  dragging.value = true;
  offsetX.value = start.offsetX + x;
  offsetY.value = start.offsetY + y;
}

async function handlePointerUp(event: PointerEvent): Promise<void> {
  const pointer = start;
  if (!pointer || event.pointerId !== pointer.id) return;
  start = null;
  if (!dragging.value) return;
  dragged = true;

  const element = box.value;
  const area = element?.parentElement?.getBoundingClientRect();
  if (!element || !area) {
    resetDrag();
    return;
  }

  const x = area.left + element.offsetLeft + pointer.offsetX + event.clientX - pointer.x;
  const y = area.top + element.offsetTop + pointer.offsetY + event.clientY - pointer.y;
  mobileCall.setPipCorner(
    nearestCorner(
      { x: x + element.offsetWidth / 2 - area.left, y: y + element.offsetHeight / 2 - area.top },
      { width: area.width, height: area.height }
    )
  );
  offsetX.value = 0;
  offsetY.value = 0;
  if (reducedMotion()) {
    resetDrag();
    return;
  }

  // Commit the new corner and start its transform from the release point.
  await nextTick();
  if (box.value !== element || start) return;
  const target = element.getBoundingClientRect();
  offsetX.value = x - target.left;
  offsetY.value = y - target.top;
  await nextTick();
  if (box.value !== element || start) return;
  element.getBoundingClientRect();
  resetDrag(true);
}

function handlePointerCancel(event?: PointerEvent): void {
  if (event && start?.id !== event.pointerId) return;
  start = null;
  resetDrag(dragging.value && !reducedMotion());
}

function reducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

function resetDrag(animate = false): void {
  if (animate && (offsetX.value || offsetY.value)) {
    window.clearTimeout(snapTimer);
    snapTimer = window.setTimeout(() => {
      snapTimer = undefined;
      if (!dragging.value) ratio.value = lastFrameRatio;
    }, SNAP_DURATION_MS);
  }
  dragging.value = false;
  if (snapTimer === undefined) ratio.value = lastFrameRatio;
  offsetX.value = 0;
  offsetY.value = 0;
}

function handleTap(): void {
  if (dragged) {
    dragged = false;
    return;
  }
  mobileCall.tapPip(props.scene);
}
</script>

<template>
  <!-- Dragging is for fingers; the tile inside stays a button for everyone. -->
  <div
    ref="box"
    :class="[
      'mobile-call-pip',
      `mobile-call-pip--${corner}`,
      { 'mobile-call-pip--expanded': expanded, 'mobile-call-pip--dragging': dragging }
    ]"
    :style="{
      '--pip-ratio': ratio,
      '--pip-snap-duration': `${SNAP_DURATION_MS}ms`,
      transform: offsetX || offsetY ? `translate(${offsetX}px, ${offsetY}px)` : undefined
    }"
    @pointerdown="handlePointerDown"
    @pointermove="handlePointerMove"
    @pointerup="handlePointerUp"
    @pointercancel="handlePointerCancel"
    @lostpointercapture="handlePointerCancel"
  >
    <MobileCallTile :participant="participant" variant="pip" @tap="handleTap" @frame="followFrame" />
    <div v-if="canFlip" class="mobile-call-pip__flip"><MobileCameraFlip variant="round" /></div>
  </div>
</template>
