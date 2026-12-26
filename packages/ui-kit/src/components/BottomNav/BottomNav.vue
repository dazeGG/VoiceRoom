<script setup lang="ts">
import type { BottomNavProps } from './types';

defineProps<BottomNavProps>();
defineSlots<{ default(): unknown }>();
</script>

<template>
  <nav class="ui-bottom-nav" :aria-label="label">
    <slot />
  </nav>
</template>
