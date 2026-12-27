<script setup lang="ts">
import Badge from '../Badge/Badge.vue';
import Pressable from '../Pressable/Pressable.vue';
import type { BottomNavItemProps } from './types';

defineProps<BottomNavItemProps>();
const emit = defineEmits<{ click: [event: MouseEvent] }>();
defineSlots<{ icon(): unknown }>();
</script>

<template>
  <Pressable
    class="ui-bottom-nav__item"
    inset
    :aria-current="current ? 'page' : undefined"
    @click="emit('click', $event)"
  >
    <span class="ui-bottom-nav__icon" aria-hidden="true"><slot name="icon" /></span>
    <span class="ui-bottom-nav__label">{{ label }}</span>
    <span v-if="badge" class="ui-bottom-nav__badge">
      <Badge :count="badge" v-bind="badgeLabel ? { label: badgeLabel } : {}" />
    </span>
  </Pressable>
</template>
