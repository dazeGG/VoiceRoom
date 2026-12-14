<script setup lang="ts">
/** One figure in 48px with what it means above it and how it changed beside it. */
defineProps<{
  value: string;
  /** What the figure is: «Визиты · 30 дней». */
  label?: string | undefined;
  /** The change, already worded: «+22%». */
  change?: string | undefined;
  /** What the change is against: «к прошлому периоду». */
  against?: string | undefined;
}>();
</script>

<template>
  <div class="admin-big-number">
    <span v-if="label" class="admin-big-number__label">{{ label }}</span>
    <span class="admin-big-number__row">
      <span class="admin-big-number__value">{{ value }}</span>
      <span v-if="change" class="admin-big-number__change"
        >{{ change }}{{ ' ' }}<span v-if="against" class="admin-big-number__against">{{ against }}</span></span
      >
    </span>
  </div>
</template>
