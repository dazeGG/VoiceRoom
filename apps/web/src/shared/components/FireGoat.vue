<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import { t } from '@/shared/i18n';
import {
  GOAT,
  GOAT_CHEER_ENDS,
  GOAT_CLIPS,
  GOAT_CUE_SECONDS,
  GOAT_INTRO_SECONDS,
  GOAT_REST_ENDS,
  goatMoment,
  needsGoatPictures,
  type GoatClip
} from '@/shared/season/goat-assets';

// The Fire Goat that knocks the six out of 2026, puts a seven in and is glad until the song ends.
const props = defineProps<{
  /** Width of the drawing in px. Left out, the parent sets `--fire-goat-size`. */
  size?: number;
  /**
   * Seconds into the intro right now, negative while it is still to start. Left out, the
   * intro plays from the moment the drawing appears.
   */
  offset?: () => number;
  /** No video: the picture of 2026 until midnight, then of 2027. */
  still?: boolean;
}>();

/** A clip this close to its start or its end is not cut into. */
const NEAR_SECONDS = 0.2;

const pictures = needsGoatPictures();
const video = computed(() => !props.still && !pictures);
const videos = useTemplateRef<HTMLVideoElement[]>('videos');
// What the <img> shows, empty once a video has taken its place.
const picture = ref(GOAT.still2026);
const playing = ref<GoatClip | null>(null);
let appeared = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

function later(seconds: number, action: () => void): void {
  clearTimeout(timer);
  timer = setTimeout(action, seconds * 1000);
}

const clock = (): number => props.offset?.() ?? (performance.now() - appeared) / 1000;
const elementOf = (clip: GoatClip): HTMLVideoElement | undefined => videos.value?.[GOAT_CLIPS.indexOf(clip)];

/** Without the video the year still changes at midnight. */
function showStill(): void {
  clearTimeout(timer);
  const at = props.offset?.() ?? GOAT_CUE_SECONDS;
  picture.value = at < GOAT_CUE_SECONDS ? GOAT.still2026 : GOAT.still2027;
  if (at < GOAT_CUE_SECONDS) later(GOAT_CUE_SECONDS - at, showStill);
}

/** An animated picture cannot be sought: who is late for the six gets the joy, with the seven already in place. */
function showPicture(at: number): void {
  if (at < GOAT_CUE_SECONDS) {
    picture.value = GOAT.pictures.intro;
    later(GOAT_INTRO_SECONDS - at, run);
  } else if (at < GOAT_CHEER_ENDS) {
    picture.value = GOAT.pictures.cheer;
    later(GOAT_CHEER_ENDS - at, run);
  } else if (at < GOAT_REST_ENDS) {
    picture.value = GOAT.pictures.rest;
    later(GOAT_REST_ENDS - at, run);
  } else picture.value = GOAT.pictures.loop;
}

/** Plays what is due by the clock. Called again at the end of every clip, so the jumps keep to the song. */
function playDue(at: number): void {
  const { clip, from, left } = goatMoment(at);
  if (left < NEAR_SECONDS && playing.value) {
    later(left, run);
    return;
  }
  const element = elementOf(clip);
  if (!element) return;
  element.muted = true;
  element.currentTime = clip === 'loop' || from < NEAR_SECONDS ? 0 : from;
  // A jump that began a little late lands on the bar all the same.
  if (clip === 'cheer' && from < NEAR_SECONDS) element.playbackRate = (left + from) / Math.max(left - 0.02, 1);
  void Promise.resolve(element.play()).catch(() => {
    // Taking the video away rejects too; whatever replaced it has its own picture.
    if (elementOf(clip) === element) showStill();
  });
  if (clip !== 'intro') return;
  // Still loading when the seven is in place: the joy does not wait for it.
  later(left, () => {
    if (playing.value) return;
    picture.value = GOAT.still2027;
    element.pause();
    run();
  });
}

function run(): void {
  clearTimeout(timer);
  if (props.still) {
    showStill();
    return;
  }
  if (video.value && playing.value === 'loop') return;
  const at = clock();
  if (at < 0) {
    picture.value = GOAT.still2026;
    later(-at, run);
  } else if (pictures) showPicture(at);
  else playDue(at);
}

function shown(clip: GoatClip): void {
  playing.value = clip;
  picture.value = '';
}

function onVisibility(): void {
  if (!document.hidden) run();
}

onMounted(() => {
  appeared = performance.now();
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
        v-for="clip in GOAT_CLIPS"
        :key="clip"
        ref="videos"
        :class="['fire-goat__layer', { 'fire-goat__layer--idle': playing !== clip }]"
        :src="GOAT.videos[clip]"
        :loop="clip === 'loop'"
        :data-clip="clip"
        preload="auto"
        muted
        playsinline
        aria-hidden="true"
        @playing="shown(clip)"
        @ended="run"
      ></video>
    </template>
  </div>
</template>
