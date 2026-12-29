<script setup lang="ts">
// One frame at its real size, scaled down to the room it has here.
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue';
import { DEVICES, scenarioQuery, type Scenario } from './scenario';

const props = defineProps<{
  scenario: Scenario;
  title: string;
  subtitle?: string;
  maxWidth: number;
  maxHeight?: number;
}>();

const device = computed(() => DEVICES[props.scenario.device]);
const src = computed(() => `/dev/new-year/frame?${new URLSearchParams(scenarioQuery(props.scenario))}`);

const box = useTemplateRef<HTMLElement>('box');
const frame = useTemplateRef<HTMLIFrameElement>('frame');
const room = ref(props.maxWidth);
const scale = computed(() =>
  Math.min(
    1,
    room.value / device.value.width,
    props.maxWidth / device.value.width,
    (props.maxHeight ?? Infinity) / device.value.height
  )
);
const line = ref('Загружается…');
let observer: ResizeObserver | undefined;
let timer: number | undefined;

onMounted(() => {
  if (typeof ResizeObserver !== 'undefined' && box.value) {
    observer = new ResizeObserver(([entry]) => {
      if (entry?.contentRect.width) room.value = entry.contentRect.width;
    });
    observer.observe(box.value);
  }
  timer = window.setInterval(() => {
    line.value = frame.value?.contentWindow?.newYearFrame?.describe() ?? 'Загружается…';
  }, 300);
});

onBeforeUnmount(() => {
  observer?.disconnect();
  window.clearInterval(timer);
});
</script>

<template>
  <figure ref="box" class="ny-sandbox__preview" :style="{ maxWidth: `${maxWidth}px` }">
    <figcaption class="ny-sandbox__caption">
      <strong>{{ title }}</strong>
      <span v-if="subtitle" class="ny-sandbox__muted">{{ subtitle }}</span>
    </figcaption>
    <div
      class="ny-sandbox__screen"
      :style="{ width: `${device.width * scale}px`, height: `${device.height * scale}px` }"
    >
      <iframe
        :key="src"
        ref="frame"
        class="ny-sandbox__frame"
        :title="title"
        :src="src"
        :style="{ width: `${device.width}px`, height: `${device.height}px`, transform: `scale(${scale})` }"
      ></iframe>
    </div>
    <p class="ny-sandbox__line">{{ line }}</p>
  </figure>
</template>
