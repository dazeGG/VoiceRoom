<script setup lang="ts">
import { useId } from 'vue';
import type { SettingsGroupProps } from './types';

withDefaults(defineProps<SettingsGroupProps>(), { variant: 'plain' });
const id = useId();
</script>

<template>
  <component
    :is="heading ? 'section' : 'div'"
    class="ui-settings-group"
    :class="{ 'ui-settings-group--card': variant === 'card' }"
    :aria-labelledby="heading ? id : undefined"
  >
    <header v-if="heading || (description && variant === 'plain') || $slots.actions" class="ui-settings-group__head">
      <div v-if="heading || description" class="ui-settings-group__text">
        <h3 v-if="heading" :id="id" class="ui-settings-group__title">{{ heading }}</h3>
        <p v-if="description && variant === 'plain'" class="ui-settings-group__description">{{ description }}</p>
      </div>
      <slot name="actions" />
    </header>
    <div v-if="variant === 'card'" class="ui-settings-group__body"><slot /></div>
    <slot v-else />
    <p v-if="description && variant === 'card'" class="ui-settings-group__description">{{ description }}</p>
  </component>
</template>
