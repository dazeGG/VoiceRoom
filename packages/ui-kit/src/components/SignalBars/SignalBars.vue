<script setup lang="ts">
import type { SignalLevel } from './types';

defineProps<{ level: SignalLevel }>();
</script>

<template>
  <span class="ui-signal-bars" :class="`ui-signal-bars--level-${level}`" aria-hidden="true">
    <span
      v-for="bar in 3"
      :key="bar"
      class="ui-signal-bars__bar"
      :class="{ 'ui-signal-bars__bar--active': bar <= level }"
    ></span>
  </span>
</template>
