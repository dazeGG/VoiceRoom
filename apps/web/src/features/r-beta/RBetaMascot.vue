<script setup lang="ts">
import { MascotIcon } from '@voiceroom/ui-kit/components';

defineProps<{ size: 'card' | 'window' }>();
</script>

<template>
  <span class="r-mascot" :class="`r-mascot--${size}`" aria-hidden="true">
    <MascotIcon variant="greet" tone="beta" :size="size === 'window' ? 80 : 64" />
  </span>
</template>
