<script setup lang="ts">
// Keep the story chrome while Reka owns modal focus and dismissal.
import { t } from '@/shared/i18n';
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { fetchWhatsNew, markWhatsNewSeen } from '@/api/auth';
import {
  Button,
  DialogRoot,
  DialogPortal,
  DialogContent,
  DialogTitle,
  DialogDescription
} from '@voiceroom/ui-kit/components';
import { WHATS_NEW_SLIDE_MS, shouldShowWhatsNew, type WhatsNewAction, type WhatsNewSlides } from '../model/whats-new';

const props = withDefaults(defineProps<{ slides: WhatsNewSlides; paused?: boolean }>(), { paused: false });

const emit = defineEmits<{
  /** A slide's extra button: open what the slide is about. */
  act: [action: WhatsNewAction];
  /** Lets the lobby hold back other prompts while the story is on screen. */
  openChange: [open: boolean];
}>();

const due = ref(false);
// Waits while a more urgent dialog, such as a new sign-in question, is up.
const open = computed(() => due.value && !props.paused);

watch(open, (isOpen) => emit('openChange', isOpen), { immediate: true });

const { slides } = props;
const actionLabels: Record<WhatsNewAction, () => string> = {
  hats: () => t('Выбрать шапку'),
  themes: () => t('Выбрать тему')
};
const selectedPoster = ref<string>();
const slide = computed(() => slides.find((item) => item.poster === selectedPoster.value) ?? slides[0]);
const index = computed(() => slides.indexOf(slide.value));
const last = computed(() => index.value === slides.length - 1);
// The last slide has run its time and stays up until the reader closes it.
const ended = ref(false);
const hovered = ref(false);
const held = ref(false);
const focused = ref(false);
const hiddenTab = ref(false);
const reducedMotion = ref(false);
const playing = ref(false);

const stageEl = ref<HTMLElement | null>(null);
const videoEl = shallowRef<HTMLVideoElement | null>(null);

const canPlay = computed(() => open.value && !reducedMotion.value && !held.value && !hiddenTab.value);
const running = computed(() => canPlay.value && playing.value && !hovered.value && !focused.value);

watch(
  [videoEl, canPlay],
  ([video, allowed]) => {
    if (!video) return;
    if (allowed) void video.play().catch(() => {});
    else video.pause();
  },
  { flush: 'post' }
);

watch(due, (isDue) => {
  if (isDue) for (const item of slides) new Image().src = item.poster;
});

let pointerStart: { x: number; y: number; at: number } | null = null;
let previousFocus: HTMLElement | null = null;
let leavingForAction = false;
let focusingStage = false;
const initialStageFocus = ref(false);

function hideLeavingStory(element: Element): void {
  element.setAttribute('inert', '');
  element.setAttribute('aria-hidden', 'true');
}

function showEnteringStory(element: Element): void {
  element.removeAttribute('inert');
  element.removeAttribute('aria-hidden');
}

function onOpenAutoFocus(event: Event): void {
  event.preventDefault();
  if (!previousFocus?.isConnected)
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  // Let the story start after the dialog takes focus. Subsequent focus pauses slide advance.
  focusingStage = true;
  initialStageFocus.value = true;
  stageEl.value?.focus();
  focusingStage = false;
}

function onCloseAutoFocus(event: Event): void {
  event.preventDefault();
  if (!props.paused && !leavingForAction && !open.value) {
    previousFocus?.focus();
    previousFocus = null;
  }
}

function onFocusOut(event: FocusEvent): void {
  if (
    event.currentTarget instanceof HTMLElement &&
    event.relatedTarget instanceof Node &&
    event.currentTarget.contains(event.relatedTarget)
  )
    return;
  focused.value = false;
}

// The card can disappear under a more urgent dialog while the pointer is over
// it or held down, and then no pointerleave or pointerup ever reaches it. Its
// reasons to wait go with it, so the story is never stuck when it comes back.
watch(
  open,
  (isOpen) => {
    if (isOpen) return;
    hovered.value = false;
    held.value = false;
    focused.value = false;
    playing.value = false;
    pointerStart = null;
  },
  { flush: 'post' }
);

let cancelled = false;
let motion: MediaQueryList | null = null;

function onMotionChange(): void {
  reducedMotion.value = motion?.matches ?? false;
  if (reducedMotion.value) playing.value = false;
}

function onVisibilityChange(): void {
  hiddenTab.value = document.hidden;
}

onMounted(() => {
  void fetchWhatsNew()
    .then((state) => {
      if (cancelled || !shouldShowWhatsNew(state)) return;
      due.value = true;
    })
    .catch(() => {
      // The announcement is optional; a failed check must not get in the way.
    });

  motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  onMotionChange();
  onVisibilityChange();
  motion.addEventListener('change', onMotionChange);
  document.addEventListener('visibilitychange', onVisibilityChange);
  // The release happens wherever the pointer went, so the window hears it.
  window.addEventListener('keydown', onKeydown);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerCancel);
});

onBeforeUnmount(() => {
  cancelled = true;
  motion?.removeEventListener('change', onMotionChange);
  document.removeEventListener('visibilitychange', onVisibilityChange);
  window.removeEventListener('keydown', onKeydown);
  window.removeEventListener('pointerup', onPointerUp);
  window.removeEventListener('pointercancel', onPointerCancel);
});

// Recorded as seen however the dialog is closed, so each release is shown once.
function finish(action?: WhatsNewAction): void {
  if (!due.value) return;
  leavingForAction = Boolean(action);
  due.value = false;
  void markWhatsNewSeen().catch(() => {});
  if (action) emit('act', action);
}

function step(delta: number): void {
  const next = slides[index.value + delta];
  if (!next) return;
  selectedPoster.value = next.poster;
  playing.value = false;
  ended.value = false;
}

function onSlideTimeUp(): void {
  if (last.value) ended.value = true;
  else step(1);
}

function onKeydown(event: KeyboardEvent): void {
  if (!open.value) return;
  if (event.key === 'ArrowRight') step(1);
  else if (event.key === 'ArrowLeft') step(-1);
}

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0) return;
  pointerStart = { x: event.clientX, y: event.clientY, at: performance.now() };
  held.value = true;
}

function onPointerUp(event: PointerEvent): void {
  held.value = false;
  const start = pointerStart;
  pointerStart = null;
  if (!start) return;
  const dx = event.clientX - start.x;
  const dy = event.clientY - start.y;
  if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) {
    step(dx < 0 ? 1 : -1);
    return;
  }
  // A quick tap turns the page as in stories: the left third goes back.
  if (Math.abs(dx) < 10 && Math.abs(dy) < 10 && performance.now() - start.at < 300) {
    const rect = stageEl.value?.getBoundingClientRect();
    if (rect) step(event.clientX - rect.left < rect.width / 3 ? -1 : 1);
  }
}

function onPointerCancel(): void {
  held.value = false;
  pointerStart = null;
}

function onHover(event: PointerEvent, value: boolean): void {
  if (event.pointerType === 'mouse') hovered.value = value;
}
</script>

<template>
  <DialogRoot
    :open="open"
    @update:open="
      (value) => {
        if (!value) finish();
      }
    "
  >
    <DialogPortal>
      <Transition
        name="stories-overlay"
        :css="!reducedMotion"
        @before-leave="hideLeavingStory"
        @before-enter="showEnteringStory"
      >
        <div v-if="open" class="stories__overlay">
          <DialogContent
            force-mount
            class="stories__card"
            aria-modal="true"
            @open-auto-focus="onOpenAutoFocus"
            @close-auto-focus="onCloseAutoFocus"
            @interact-outside.prevent
            @pointerenter="onHover($event, true)"
            @pointerleave="onHover($event, false)"
            @focusin="focused = !focusingStage"
            @focusout="onFocusOut"
          >
            <div class="stories__progress" aria-hidden="true">
              <span v-for="(item, i) in slides" :key="item.poster" class="stories__segment">
                <span
                  v-if="i < index || (i === index && (ended || reducedMotion))"
                  class="stories__fill stories__fill--full"
                ></span>
                <span
                  v-else-if="i === index"
                  class="stories__fill stories__fill--run"
                  :class="{ 'stories__fill--paused': !running }"
                  :style="{ animationDuration: `${WHATS_NEW_SLIDE_MS}ms` }"
                  @animationend="onSlideTimeUp"
                ></span>
              </span>
            </div>

            <div class="stories__head">
              <span class="stories__kicker"
                >{{ t('Что нового в VoiceRoom ·') }} {{ index + 1 }} {{ t('из') }} {{ slides.length }}</span
              >
              <Button v-if="!last" variant="plain" size="inline" class="stories__quiet" @click="finish()">
                {{ t('Пропустить') }}
              </Button>
            </div>

            <div
              ref="stageEl"
              class="stories__stage"
              :class="{ 'stories__stage--initial-focus': initialStageFocus }"
              tabindex="0"
              @blur="initialStageFocus = false"
              @pointerdown="onPointerDown"
            >
              <Transition
                name="stories-slide"
                :css="!reducedMotion"
                :mode="reducedMotion ? 'default' : 'out-in'"
                @before-leave="hideLeavingStory"
                @before-enter="showEnteringStory"
              >
                <div :key="slide.poster" class="stories__slide">
                  <video
                    v-if="slide.video"
                    :key="String(reducedMotion)"
                    ref="videoEl"
                    class="stories__image"
                    :src="reducedMotion ? undefined : slide.video"
                    :poster="slide.poster"
                    :aria-label="slide.alt"
                    :autoplay="canPlay"
                    :preload="reducedMotion ? 'none' : 'auto'"
                    width="816"
                    height="612"
                    muted
                    loop
                    playsinline
                    @playing="playing = true"
                    @waiting="playing = false"
                  />
                  <img
                    v-else
                    class="stories__image"
                    :src="slide.poster"
                    :alt="slide.alt"
                    width="816"
                    height="612"
                    @load="playing = true"
                  />
                  <DialogTitle as="h2" class="stories__title">{{ slide.title }}</DialogTitle>
                  <DialogDescription as="p" class="stories__text">{{ slide.text }}</DialogDescription>
                </div>
              </Transition>
            </div>

            <div class="stories__actions">
              <Button v-if="index > 0" variant="plain" size="inline" class="stories__quiet" @click="step(-1)">{{
                t('Назад')
              }}</Button>
              <span class="stories__spacer"></span>
              <Button v-if="slide.action" variant="ghost" type="button" @click="finish(slide.action)">
                {{ actionLabels[slide.action]() }}
              </Button>
              <Button v-if="last" variant="primary" type="button" @click="finish()">{{ t('Понятно') }}</Button>
              <Button v-else variant="primary" type="button" @click="step(1)">{{ t('Далее') }}</Button>
            </div>
          </DialogContent>
        </div>
      </Transition>
    </DialogPortal>
  </DialogRoot>
</template>
