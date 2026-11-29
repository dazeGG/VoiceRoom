<script setup lang="ts">
import type { ControlGroupProps } from './types';

withDefaults(defineProps<ControlGroupProps>(), { variant: 'track' });
</script>

<template>
  <div class="ui-segment" :class="{ 'ui-segment--attached': variant === 'attached' }" role="group" :aria-label="label">
    <slot />
  </div>
</template>
