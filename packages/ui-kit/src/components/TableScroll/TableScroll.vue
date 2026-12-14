<script setup lang="ts">
withDefaults(
  defineProps<{
    label: string;
    /** `surface` paints the card background; `plain` is transparent, for a table that sits directly on a page. */
    variant?: 'surface' | 'plain';
  }>(),
  { variant: 'surface' }
);
</script>

<template>
  <div
    :class="['ui-table-scroll', { 'ui-table-scroll--plain': variant === 'plain' }]"
    role="region"
    :aria-label="label"
    tabindex="0"
  >
    <slot />
  </div>
</template>
