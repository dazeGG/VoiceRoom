<script setup lang="ts">
import type { CardProps } from './types';

withDefaults(defineProps<CardProps>(), { as: 'div', variant: 'default' });
</script>

<template>
  <component :is="as" :class="['ui-card', { 'ui-card--dashed': variant === 'dashed' }]"><slot /></component>
</template>
