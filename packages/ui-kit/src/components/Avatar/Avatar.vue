<script setup lang="ts">
import { EARNED_HAT_IDS } from '@voiceroom/shared/contracts/hats';
import { AvatarFallback, AvatarImage, AvatarRoot } from 'reka-ui';
import { computed } from 'vue';

import { avatarInitial } from '@voiceroom/ui-kit/avatar-initial';
import { getAvatarColor } from '@voiceroom/ui-kit/avatar-colors';

import AvatarHat from '../AvatarHat/AvatarHat.vue';
import MascotIcon from '../MascotIcon/MascotIcon.vue';
import type { AvatarProps } from './types';

const props = withDefaults(defineProps<AvatarProps>(), {
  src: null,
  colorKey: '',
  size: 36,
  shape: 'circle',
  background: null,
  foreground: null,
  online: null,
  showDot: false,
  dnd: false,
  afk: false,
  brand: false,
  hat: null
});

// An earned hat plays its effect wherever it is shown. `still` and `putOn` stay explicit.
const shownHatMotion = computed(() => {
  if (props.hatMotion) return props.hatMotion;
  if (props.hat && props.hat !== 'ghost' && EARNED_HAT_IDS.some((id) => id === props.hat)) return 'loop';
  return 'still';
});

const presence = computed(() => (props.dnd ? 'dnd' : props.afk ? 'afk' : props.online ? 'online' : 'offline'));
const palette = computed(() => getAvatarColor(props.colorKey));
// Public hook for user CSS. It reports who the person is, with or without the presence dot.
const vrState = computed(
  () =>
    [props.speaking && 'speaking', presence.value !== 'offline' && (presence.value === 'afk' ? 'away' : presence.value)]
      .filter(Boolean)
      .join(' ') || undefined
);

defineSlots<{ fallback?(): unknown }>();
</script>

<template>
  <AvatarRoot
    :key="src ?? ''"
    as="span"
    data-vr-part="avatar"
    :data-vr-state="vrState"
    :class="[
      'ui-avatar',
      {
        'ui-avatar--squircle': shape === 'squircle',
        'ui-avatar--speaking': speaking,
        'ui-avatar--ringing': ringing,
        'ui-avatar--ringing-animated': ringing === 'ringing',
        'ui-avatar--ringing-stage': ringing && size >= 96
      }
    ]"
    :style="{
      '--avatar-dimension': size === 80 ? undefined : `var(--size-${size}, ${size}px)`,
      '--ring': ring,
      background: brand ? 'transparent' : background || palette.background,
      color: foreground || (background ? 'var(--vr-text)' : palette.foreground)
    }"
    aria-hidden="true"
  >
    <AvatarImage v-if="src && !brand" :src="src" alt="" />
    <AvatarFallback
      ><MascotIcon v-if="brand" variant="still" tone="brand" :size="size" /><slot v-else name="fallback">{{
        avatarInitial(name)
      }}</slot></AvatarFallback
    >
    <AvatarHat v-if="hat" :key="hat" :hat="hat" :motion="shownHatMotion" />
    <span
      v-if="showDot"
      :class="[
        'ui-avatar__dot',
        `ui-avatar__dot--${presence}`,
        { 'ui-avatar__dot--small': size <= 28, 'ui-avatar__dot--large': size >= 56 }
      ]"
    />
  </AvatarRoot>
</template>
