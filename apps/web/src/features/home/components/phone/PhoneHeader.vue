<script setup lang="ts">
defineProps<{ title: string }>();
defineSlots<{ default?(): unknown }>();
</script>

<template>
  <header class="phone-screen__header">
    <h1 class="phone-screen__title">{{ title }}</h1>
    <slot />
  </header>
</template>
