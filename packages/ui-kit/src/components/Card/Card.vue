<script setup lang="ts">
import { followPointer } from '../pointer-glow';
import type { CardProps } from './types';

const props = withDefaults(defineProps<CardProps>(), { as: 'div', variant: 'default' });

function onPointerMove(event: PointerEvent): void {
  if (props.variant === 'beta') followPointer(event);
}
</script>

<template>
  <component
    :is="as"
    :class="[
      'ui-card',
      {
        'ui-card--dashed': variant === 'dashed',
        'ui-card--raised': variant === 'raised',
        'ui-card--beta': variant === 'beta',
        'ui-card--flush': flush
      }
    ]"
    @pointermove="onPointerMove"
    ><slot
  /></component>
</template>
