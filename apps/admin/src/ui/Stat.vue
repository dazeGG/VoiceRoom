<script setup lang="ts">
import type { Tone } from './types.ts';

defineProps<{
  label: string;
  note?: string | undefined;
  tone?: Tone | undefined;
  dot?: Tone | undefined;
  /** A value too long for one column of the row (two figures with their units) takes two. */
  wide?: boolean | undefined;
}>();
</script>

<template>
  <div class="admin-stat" :class="{ 'admin-stat--wide': wide }" role="listitem">
    <span class="admin-stat__label">
      <span v-if="dot" class="admin-stat__dot" :class="'admin-tone--' + dot" aria-hidden="true" />{{ label }}
    </span>
    <span class="admin-stat__value" :class="tone && 'admin-tone--' + tone"><slot /></span>
    <span v-if="note || $slots.note" class="admin-stat__note"
      ><slot name="note">{{ note }}</slot></span
    >
  </div>
</template>
