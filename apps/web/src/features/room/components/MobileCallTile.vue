<script setup lang="ts">
import { Avatar, Pressable, Button } from '@voiceroom/ui-kit/components';
// One person on the phone layout. The picture is never cropped: it is fitted
// whole, and a blurred copy of the same frame fills the rest of the tile.
import { t } from '@/shared/i18n';
import { HeadphoneOff, MicOff, MonitorPlay } from '@lucide/vue';
import { computed, useTemplateRef, watch, type Directive } from 'vue';
import { presentRemoteCamera } from '@voiceroom/call/engine/services/livekit/remote-participants';
import type { Participant } from '@voiceroom/call/engine/core/types';
import { state as roomState } from '@voiceroom/call/engine/core/room-runtime.store';
import { enterScreenView } from '@voiceroom/call/engine/ui/screen-view';
import { keepVideoFitted } from '@voiceroom/call/engine/ui/video-fit';
import EmojiText from '@/shared/chat/EmojiText.vue';
import { createLogger, errorContext } from '@/shared/log';
import { getAvatarPresentation } from '@voiceroom/ui/avatar-presentation';
import { useGuestTryOnStore } from '@/entities/hats/guest-try-on.store';
import GuestTryOn from './GuestTryOn.vue';

const log = createLogger('room:mobile-tile');

const { participant, variant = 'grid' } = defineProps<{
  participant: Participant;
  /** `bleed` fills the whole screen, `pip` is the floating picture-in-picture. */
  variant?: 'grid' | 'focus' | 'strip' | 'bleed' | 'pip';
}>();

const emit = defineEmits<{
  tap: [];
  /** The camera's width over its height, `null` while there is no picture. */
  frame: [ratio: number | null];
}>();

const avatar = computed(() => getAvatarPresentation(participant));
const tryOn = useGuestTryOnStore();
const guestTile = computed(() => participant.isLocal && tryOn.onTile);
const hat = computed(() => (guestTile.value ? tryOn.tileHat : participant.hat));
// The kit Avatar draws the picture, the initials and the hat; a size per layout stands in for the old fluid one.
const AVATAR_SIZES = { pip: 28, strip: 40, grid: 64, focus: 80, bleed: 96 } as const;
const cameraStream = computed(() => participant.cameraStream);
const cameraVideo = useTemplateRef<HTMLVideoElement>('cameraVideo');
const mirrored = computed(() => participant.isLocal && roomState.cameraFacing !== 'environment');
const canWatch = computed(() => !participant.isLocal && participant.screen);
// Public hook for user CSS, the same names as on the desktop tile.
const vrState = computed(
  () =>
    [
      participant.speaking && 'speaking',
      participant.muted && 'muted',
      participant.deafened && 'deafened',
      cameraStream.value && 'camera',
      participant.screen && 'sharing',
      participant.isLocal && 'self'
    ]
      .filter(Boolean)
      .join(' ') || undefined
);

watch(
  [cameraVideo, cameraStream, () => participant.isLocal, () => variant],
  ([video, stream, local, presentation], _previous, onCleanup) => {
    if (!video || !stream || local) return;
    onCleanup(presentRemoteCamera(stream, presentation === 'grid' || presentation === 'strip' ? video : undefined));
  },
  { immediate: true, flush: 'post' }
);

function showCamera(video: HTMLVideoElement, stream: MediaStream): void {
  video.srcObject = stream;
  void video.play().catch(() => {});
}

// A phone camera can change its shape while it starts or turns, so the size
// is reported on every change, not only once.
function reportFrame(video: HTMLVideoElement): () => void {
  const report = (): void => {
    if (video.videoWidth > 0 && video.videoHeight > 0) emit('frame', video.videoWidth / video.videoHeight);
  };
  video.addEventListener('loadedmetadata', report);
  video.addEventListener('resize', report);
  report();
  return () => {
    video.removeEventListener('loadedmetadata', report);
    video.removeEventListener('resize', report);
    emit('frame', null);
  };
}

interface CameraBinding {
  stream: MediaStream;
  /** The picture itself (not the blurred copy) reports its size and is kept fitted. */
  main: boolean;
}

const stopWatching = new WeakMap<HTMLVideoElement, () => void>();

const vCamera: Directive<HTMLVideoElement, CameraBinding> = {
  mounted(video, { value }) {
    showCamera(video, value.stream);
    if (!value.main) return;
    const stopReport = variant === 'pip' ? reportFrame(video) : undefined;
    const stopFit = keepVideoFitted(video);
    stopWatching.set(video, () => {
      stopReport?.();
      stopFit();
    });
  },
  updated(video, { value, oldValue }) {
    if (value.stream !== oldValue?.stream) showCamera(video, value.stream);
  },
  unmounted(video) {
    video.srcObject = null;
    stopWatching.get(video)?.();
    stopWatching.delete(video);
  }
};

// The button also identifies my tile for assistive technology.
const spokenLabel = computed(() =>
  [
    participant.name,
    participant.isLocal ? t('вы') : '',
    participant.muted ? t('микрофон выключен') : '',
    participant.deafened ? t('звук выключен') : ''
  ]
    .filter(Boolean)
    .join(', ')
);

function watchScreen(event: MouseEvent): void {
  event.stopPropagation();
  void enterScreenView(participant.id).catch((error: unknown) =>
    log.error('screen view action failed', errorContext(error))
  );
}
</script>

<template>
  <div
    :class="[
      'mobile-call-tile',
      `mobile-call-tile--${variant}`,
      { 'mobile-call-tile--camera': cameraStream, 'mobile-call-tile--speaking': participant.speaking }
    ]"
    data-vr-part="participant"
    :data-vr-state="vrState"
    :data-peer-id="participant.id"
    :style="{ '--participant-pastel': avatar.background, '--participant-avatar-fg': avatar.foreground }"
  >
    <template v-if="cameraStream">
      <!-- The picture-in-picture takes the camera's own shape, so nothing is left to fill:
           its picture fills the box outright, and Safari on iPhone has no stale size to fit
           it by (WebKit bug 275210). -->
      <video
        v-if="variant !== 'pip'"
        v-camera="{ stream: cameraStream, main: false }"
        :class="['mobile-call-tile__backdrop', { 'mobile-call-tile__backdrop--mirrored': mirrored }]"
        aria-hidden="true"
        autoplay
        playsinline
        muted
      ></video>
      <video
        ref="cameraVideo"
        v-camera="{ stream: cameraStream, main: true }"
        :class="['mobile-call-tile__video', { 'mobile-call-tile__video--mirrored': mirrored }]"
        data-vr-part="participant-video"
        :style="{ objectFit: variant === 'pip' ? 'fill' : undefined }"
        autoplay
        playsinline
        muted
      ></video>
    </template>
    <div v-else class="mobile-call-tile__face">
      <Avatar
        :class="['mobile-call-tile__avatar', { 'mobile-call-tile__avatar--hat': hat }]"
        data-vr-part="participant-avatar"
        :name="participant.name"
        :src="avatar.src"
        :size="AVATAR_SIZES[variant]"
        :background="avatar.background"
        :foreground="avatar.foreground"
        :hat="hat"
        :hat-motion="participant.hatDrop ? 'putOn' : undefined"
      >
        <template #fallback>{{ avatar.initials }}</template>
      </Avatar>
      <div v-if="guestTile && variant !== 'strip' && variant !== 'pip'" class="mobile-call-tile__avatar-action">
        <GuestTryOn :name="participant.name" :color-key="participant.avatarColorKey" />
      </div>
    </div>
    <!-- Tile actions are siblings of the full-tile button. -->
    <Pressable inset class="mobile-call-tile__hit" :aria-label="spokenLabel" @click="emit('tap')"></Pressable>
    <div class="mobile-call-tile__name" data-vr-part="participant-name" aria-hidden="true">
      <span class="mobile-call-tile__name-text"><EmojiText :text="participant.name" /></span>
      <span v-if="participant.muted" class="mobile-call-tile__icon"><MicOff /></span>
      <span v-if="participant.deafened" class="mobile-call-tile__icon"><HeadphoneOff /></span>
    </div>
    <Button
      v-if="canWatch"
      variant="outline"
      scrim
      :aria-label="t('Экран')"
      size="sm"
      class="mobile-call-tile__screen"
      :disabled="roomState.screenRequesting"
      @click="watchScreen"
    >
      <template #icon><MonitorPlay aria-hidden="true" /></template>
      <span class="mobile-call-tile__screen-label">{{ t('Экран') }}</span>
    </Button>
  </div>
</template>
