<script setup lang="ts">
defineProps<{ label: string }>();
</script>

<template>
  <div class="ui-table-scroll" role="region" :aria-label="label" tabindex="0">
    <slot />
  </div>
</template>
