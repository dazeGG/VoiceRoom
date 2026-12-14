<script setup lang="ts">
import { useId } from 'vue';

/** A block of a page: a 16px heading, a quiet note on its right, and the content below. */
defineProps<{ title: string; note?: string | undefined }>();
const id = useId();
</script>

<template>
  <section class="admin-page-section" :aria-labelledby="id">
    <header class="admin-page-section__head">
      <h2 :id="id" class="admin-page-section__title">{{ title }}</h2>
      <p v-if="note || $slots.note" class="admin-page-section__note">
        <slot name="note">{{ note }}</slot>
      </p>
    </header>
    <slot />
  </section>
</template>
