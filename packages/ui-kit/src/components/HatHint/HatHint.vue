<script setup lang="ts">
import { computed } from 'vue';
import { EARNED_HAT_IDS } from '@voiceroom/shared/contracts/hats';

import Button from '../Button/Button.vue';
import HoverCard from '../HoverCard/HoverCard.vue';
import type { AvatarHatMotion } from '../AvatarHat/types';
import type { HatHintProps } from './types';

const props = withDefaults(defineProps<HatHintProps>(), { side: 'top', focusable: true });
const emit = defineEmits<{ action: [] }>();
defineSlots<{ default(props: { motion: AvatarHatMotion }): unknown }>();

const bare = computed(() => props.disabled || !props.hat || !props.label);
const open = defineModel<boolean>('open', { default: false });
// An earned hat plays its own effect while the hint is open, unless the surface keeps everything still.
const motion = computed<AvatarHatMotion>(() =>
  open.value && !props.still && EARNED_HAT_IDS.some((id) => id === props.hat) ? 'loop' : 'still'
);

function act(): void {
  open.value = false;
  emit('action');
}
</script>

<template>
  <slot v-if="bare" motion="still" />
  <HoverCard v-else v-model:open="open" preview :aria-label="label" :side="side" align="center">
    <template #trigger>
      <span
        class="ui-hat-hint"
        :tabindex="focusable ? 0 : undefined"
        :role="focusable ? 'img' : undefined"
        :aria-label="focusable ? label : undefined"
      >
        <slot :motion="motion" />
      </span>
    </template>
    <div class="ui-hat-hint__card">
      <span class="ui-hat-hint__copy">
        <span class="ui-hat-hint__name">{{ label }}</span>
        <span class="ui-hat-hint__rule">{{ rule }}</span>
      </span>
      <Button v-if="actionLabel" class="ui-hat-hint__action" variant="plain" size="inline" @click="act">{{
        actionLabel
      }}</Button>
    </div>
  </HoverCard>
</template>
