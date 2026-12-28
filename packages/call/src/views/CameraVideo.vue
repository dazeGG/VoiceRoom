<script setup lang="ts">
// A camera's <video>, standing where this component is, with no wrapper around
// it. The element is pooled (engine/ui/camera-videos.ts): a tile drawn by
// another layout takes over the same, still playing one.
import { getCurrentInstance, normalizeClass, onBeforeUnmount, onMounted, shallowRef, watch, watchEffect } from 'vue';
import { releaseCameraVideo, takeCameraVideo } from '../engine/ui/camera-videos';

const props = defineProps<{
  stream: MediaStream;
  videoClass: string | Array<string | Record<string, boolean>>;
  /** The blurred copy behind a picture, hidden from assistive technology. */
  backdrop?: boolean;
  /** The element's public `data-vr-part` name. */
  part?: string;
  /** Stretches the picture over its box whatever the stylesheet says. */
  fill?: boolean;
}>();

const emit = defineEmits<{
  /** The element now shown here, `null` once it is released. */
  video: [element: HTMLVideoElement | null];
}>();

const instance = getCurrentInstance();
const element = shallowRef<HTMLVideoElement | null>(null);

// The element is not drawn by this template, so it is dressed by hand, leaving nothing
// from its last place. Its inline width and opacity belong to the fitting.
function dress(video: HTMLVideoElement): void {
  video.className = normalizeClass(props.videoClass);
  if (props.part) video.setAttribute('data-vr-part', props.part);
  else video.removeAttribute('data-vr-part');
  if (props.backdrop) video.setAttribute('aria-hidden', 'true');
  else video.removeAttribute('aria-hidden');
  video.style.objectFit = props.fill ? 'fill' : '';
}

function show(own?: HTMLVideoElement | null): void {
  // An empty slot leaves a fragment, and `$el` is the text node that marks its start.
  const start: unknown = instance?.proxy?.$el;
  if (!(start instanceof Node) || !start.parentNode) return;
  element.value = takeCameraVideo(props.stream, Boolean(props.backdrop), start.parentNode, start.nextSibling, own);
  dress(element.value);
  emit('video', element.value);
}

function hide(): void {
  if (!element.value) return;
  releaseCameraVideo(element.value);
  element.value = null;
  emit('video', null);
}

watchEffect(
  () => {
    if (element.value) dress(element.value);
  },
  { flush: 'post' }
);

// Releases happen while Vue patches and takes after the whole flush, so a tile
// finds the element another one has let go whatever their order.
onMounted(() => show());
onBeforeUnmount(hide);
let replaced: HTMLVideoElement | null = null;
watch(
  () => props.stream,
  () => {
    replaced = element.value;
    hide();
  }
);
watch(
  () => props.stream,
  () => {
    show(replaced);
    replaced = null;
  },
  { flush: 'post' }
);
</script>

<template>
  <slot />
</template>
