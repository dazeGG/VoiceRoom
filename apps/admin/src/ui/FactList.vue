<script setup lang="ts">
/** Facts one under another: each a FactRow, set apart by hairlines. */
defineProps<{ label: string }>();
</script>

<template>
  <dl class="admin-facts" :aria-label="label"><slot /></dl>
</template>
