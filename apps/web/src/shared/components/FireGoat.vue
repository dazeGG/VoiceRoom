<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import { t } from '@/shared/i18n';
import { GOAT, GOAT_CUE_SECONDS, GOAT_INTRO_SECONDS, needsGoatPictures } from '@/shared/season/goat-assets';

// The Fire Goat that knocks the six out of 2026 and puts a seven in.
const props = defineProps<{
  /** Width of the drawing in px. Left out, the parent sets `--fire-goat-size`. */
  size?: number;
  /**
   * Seconds into the intro right now, negative while it is still to start. Read when the
   * drawing appears and when the tab comes back. Left out, the intro plays from the start.
   */
  offset?: () => number;
  /** No video: the picture of 2026 until the seven is due, then of 2027. */
  still?: boolean;
}>();

const pictures = needsGoatPictures();
const video = computed(() => !props.still && !pictures);
const intro = useTemplateRef<HTMLVideoElement>('intro');
const loop = useTemplateRef<HTMLVideoElement>('loop');
// What the <img> shows, empty once a video has taken its place.
const picture = ref(GOAT.still2026);
const playing = ref<'intro' | 'loop' | null>(null);
let looping = false;
let timer: ReturnType<typeof setTimeout> | undefined;

function later(seconds: number, action: () => void): void {
  timer = setTimeout(action, seconds * 1000);
}

function startLoop(): void {
  const element = loop.value;
  if (!element || looping) return;
  looping = true;
  element.muted = true;
  void Promise.resolve(element.play()).catch(() => {
    looping = false;
    picture.value = GOAT.still2027;
  });
}

/** Without the video the year still changes on the cue. */
function showStill(): void {
  clearTimeout(timer);
  const at = props.offset?.() ?? GOAT_CUE_SECONDS;
  picture.value = at < GOAT_CUE_SECONDS ? GOAT.still2026 : GOAT.still2027;
  if (at < GOAT_CUE_SECONDS) later(GOAT_CUE_SECONDS - at, showStill);
}

function playIntro(at: number): void {
  const element = intro.value;
  if (!element) return;
  if (at >= GOAT_INTRO_SECONDS) {
    startLoop();
    return;
  }
  element.muted = true;
  element.currentTime = at;
  void Promise.resolve(element.play()).catch(() => {
    // Taking the video away rejects too; whatever replaced it has its own picture.
    if (intro.value === element) showStill();
  });
  // Still loading when the seven is due: it does not wait, and the loop already has it.
  later(GOAT_CUE_SECONDS - at, () => {
    if (playing.value) return;
    picture.value = GOAT.still2027;
    element.pause();
    startLoop();
  });
}

function run(): void {
  clearTimeout(timer);
  if (looping && video.value) return;
  const at = props.offset?.() ?? 0;
  if (props.still) {
    showStill();
    return;
  }
  if (at < 0) {
    picture.value = GOAT.still2026;
    later(-at, run);
    return;
  }
  if (pictures) {
    // An animated picture cannot be sought: a late viewer gets the loop, with the seven already in place.
    picture.value = at < GOAT_CUE_SECONDS ? GOAT.introPicture : GOAT.loopPicture;
    if (at < GOAT_CUE_SECONDS) later(GOAT_INTRO_SECONDS - at, () => (picture.value = GOAT.loopPicture));
    return;
  }
  playIntro(at);
}

function shown(which: 'intro' | 'loop'): void {
  playing.value = which;
  picture.value = '';
}

function onVisibility(): void {
  if (!document.hidden) run();
}

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibility);
  run();
});

onBeforeUnmount(() => {
  clearTimeout(timer);
  document.removeEventListener('visibilitychange', onVisibility);
});

watch(
  () => props.still,
  () => {
    looping = false;
    playing.value = null;
    run();
  },
  { flush: 'post' }
);
</script>

<template>
  <div
    class="fire-goat"
    role="img"
    :aria-label="t('Огненная Коза выбивает копытом шестёрку и ставит семёрку: 2026 превращается в 2027')"
    :style="size ? { '--fire-goat-size': `${size}px` } : undefined"
  >
    <img v-if="picture" class="fire-goat__layer" :src="picture" alt="" />
    <template v-if="video">
      <video
        ref="intro"
        :class="['fire-goat__layer', { 'fire-goat__layer--idle': playing !== 'intro' }]"
        :src="GOAT.introVideo"
        preload="auto"
        muted
        playsinline
        aria-hidden="true"
        @playing="shown('intro')"
        @ended="startLoop"
      ></video>
      <video
        ref="loop"
        :class="['fire-goat__layer', { 'fire-goat__layer--idle': playing !== 'loop' }]"
        :src="GOAT.loopVideo"
        preload="auto"
        muted
        loop
        playsinline
        aria-hidden="true"
        @playing="shown('loop')"
      ></video>
    </template>
  </div>
</template>
