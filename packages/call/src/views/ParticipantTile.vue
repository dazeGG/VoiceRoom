<script setup lang="ts">
import { t } from '@voiceroom/ui-kit/i18n';
import { Button, ParticipantTileFace, type ParticipantTileFaceProps } from '@voiceroom/ui-kit/components';
import { MonitorPlay } from '@lucide/vue';
import { computed, ref, watch } from 'vue';
import type { HatId } from '@voiceroom/shared/contracts/hats';
import type { AvatarHatKind } from '@voiceroom/ui-kit/components';
import { presentRemoteCamera } from '../engine/services/livekit/remote-participants';
import type { Participant } from '../engine/core/types';
import { keepVideoFitted } from '../engine/ui/video-fit';
import type { CallAvatar } from './types';

const {
  participant,
  variant = 'grid',
  state = 'connected',
  screenRequesting,
  viewing,
  contextMenu,
  staticTile,
  hatHint = null,
  hatView = null
} = defineProps<{
  participant: Pick<
    Participant,
    'id' | 'name' | 'isLocal' | 'deafened' | 'muted' | 'screen' | 'speaking' | 'cameraStream' | 'statusLabel'
  > & { hat?: HatId | null | undefined; hatDrop?: boolean | undefined };
  avatar: CallAvatar;
  /** The card about someone else's hat; none on your own tile. */
  hatHint?: ParticipantTileFaceProps['hatHint'] | null;
  /** What to draw on the avatar instead of the participant's own hat (a guest's ghost or try-on, seen by them only); none means the participant's own. */
  hatView?: AvatarHatKind | null;
  variant?: 'grid' | 'focus' | 'strip';
  state?: ParticipantTileFaceProps['state'];
  viewing: boolean;
  mirrored: boolean;
  screenRequesting: boolean;
  contextMenu?: boolean;
  staticTile?: boolean;
}>();

const emit = defineEmits<{
  activate: [];
  watchScreen: [];
  hatAction: [];
  contextMenu: [x: number, y: number, tile: HTMLElement | null];
}>();

defineSlots<{
  name?(): unknown;
  badge?(): unknown;
  /** An action centred below the avatar. */
  tryon?(): unknown;
}>();

const tile = ref<HTMLElement | null>(null);
const cameraVideo = ref<HTMLVideoElement | null>(null);
const connected = computed(() => state === 'connected');
const canActivate = computed(() => connected.value && !staticTile);
const canOpenContextMenu = computed(() => contextMenu && (connected.value || staticTile));
const canWatch = computed(() => connected.value && !participant.isLocal && participant.screen && !viewing);
const screenActionLabel = computed(() => (screenRequesting ? t('Подключение') : t('Смотреть экран')));
const cameraStream = computed(() => (connected.value ? participant.cameraStream : null));
// Public hook for user CSS, the same facts as the modifier classes.
const vrState = computed(
  () =>
    [
      connected.value && participant.speaking && 'speaking',
      connected.value && participant.muted && 'muted',
      connected.value && participant.deafened && 'deafened',
      cameraStream.value && 'camera',
      connected.value && participant.screen && 'sharing',
      participant.isLocal && 'self'
    ]
      .filter(Boolean)
      .join(' ') || undefined
);

watch(
  [cameraVideo, cameraStream, () => participant.isLocal, () => variant],
  ([video, stream, local, presentation], _previous, onCleanup) => {
    if (!video || !stream) return;
    video.srcObject = stream;
    void video.play().catch(() => {});
    const stop = local ? undefined : presentRemoteCamera(stream, presentation === 'focus' ? undefined : video);
    onCleanup(() => {
      stop?.();
      video.srcObject = null;
    });
  },
  { flush: 'post' }
);

watch(
  cameraVideo,
  (video, _previous, onCleanup) => {
    if (video) onCleanup(keepVideoFitted(video));
  },
  { flush: 'post' }
);

function handleTileClick(event: MouseEvent): void {
  if (!canActivate.value) return;
  if (event.target instanceof Element && event.target.closest('button, select, input, a')) return;
  emit('activate');
}

function handleScreenAction(event: MouseEvent): void {
  event.stopPropagation();
  emit('watchScreen');
}

function handleContextMenu(event: MouseEvent): void {
  if (!canOpenContextMenu.value) return;
  event.preventDefault();
  event.stopPropagation();
  emit('contextMenu', event.clientX, event.clientY, tile.value);
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.target !== tile.value) return;
  if (canActivate.value && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault();
    emit('activate');
    return;
  }
  if (!canOpenContextMenu.value) return;
  const isContextKey = event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
  if (!isContextKey || !tile.value) return;
  event.preventDefault();
  event.stopPropagation();
  const rect = tile.value.getBoundingClientRect();
  emit('contextMenu', rect.left + rect.width / 2, rect.top + rect.height / 2, tile.value);
}
</script>

<template>
  <div
    ref="tile"
    data-vr-part="participant"
    :data-vr-state="vrState"
    :role="canActivate ? 'button' : canOpenContextMenu ? 'group' : undefined"
    :class="[
      'participant',
      `participant--${variant}`,
      {
        'participant--static': staticTile,
        'participant--local': participant.isLocal,
        'participant--deafened': connected && participant.deafened,
        'participant--muted': connected && participant.muted,
        'participant--screen': connected && participant.screen,
        'participant--camera': cameraStream,
        'participant--speaking': connected && participant.speaking
      }
    ]"
    :data-peer-id="participant.id"
    :tabindex="canActivate || canOpenContextMenu ? 0 : undefined"
    :aria-haspopup="canOpenContextMenu ? 'menu' : undefined"
    :aria-label="
      canOpenContextMenu
        ? t('{p0}. Откройте контекстное меню Shift+F10 или клавишей меню.', { p0: participant.name })
        : undefined
    "
    :style="{ '--participant-pastel': avatar.background, '--participant-avatar-fg': avatar.foreground }"
    @click="handleTileClick"
    @contextmenu="handleContextMenu"
    @keydown="handleKeydown"
  >
    <video
      v-if="cameraStream"
      ref="cameraVideo"
      :class="['participant__camera', { 'participant__camera--mirrored': mirrored }]"
      data-vr-part="participant-video"
      autoplay
      playsinline
      muted
    ></video>
    <ParticipantTileFace
      :name="participant.name"
      :initials="avatar.initials"
      :avatar-src="avatar.src"
      :hat="hatView ?? participant.hat"
      :hat-hint="hatHint ?? undefined"
      :hat-motion="participant.hatDrop ? 'putOn' : undefined"
      :local="participant.isLocal"
      :status-label="participant.statusLabel"
      :state="state"
      @hat-action="emit('hatAction')"
    >
      <template #name
        ><slot name="name">{{ participant.name }}</slot></template
      >
      <template #badge><slot name="badge" /></template>
      <Button
        class="participant__screen-action"
        size="sm"
        variant="primary"
        :hidden="!canWatch"
        :disabled="screenRequesting"
        @click="handleScreenAction"
      >
        <template #icon><MonitorPlay aria-hidden="true" /></template>
        <span>{{ screenActionLabel }}</span>
      </Button>
    </ParticipantTileFace>
    <div v-if="connected && $slots.tryon" class="participant__avatar-action">
      <slot name="tryon" />
    </div>
  </div>
</template>
