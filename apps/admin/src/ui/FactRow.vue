<script setup lang="ts">
/** One fact: what it is on the left, its value on the right. */
defineProps<{ label: string; value?: string | number | undefined; note?: string | undefined }>();
</script>

<template>
  <div class="admin-fact">
    <dt class="admin-fact__label">{{ label }}</dt>
    <dd class="admin-fact__value">
      <slot>{{ value }}</slot>
      <span v-if="note" class="admin-fact__note">{{ note }}</span>
    </dd>
  </div>
</template>
