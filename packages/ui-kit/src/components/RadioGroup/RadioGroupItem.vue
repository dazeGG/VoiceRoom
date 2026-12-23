<script setup lang="ts">
import { RadioGroupItem } from 'reka-ui';
import { computed, useId } from 'vue';
import type { RadioGroupItemProps } from './types';

const props = defineProps<RadioGroupItemProps>();
const id = useId();
const labelId = `${id}-label`;
const descriptionId = `${id}-description`;

// A corner frame draws its marker where the option's value says.
const cornerClasses = computed(() => {
  const value = props.option.value;
  return [
    value.includes('bottom') ? 'ui-choice__corner--bottom' : 'ui-choice__corner--top',
    value.includes('right') ? 'ui-choice__corner--right' : 'ui-choice__corner--left'
  ];
});
</script>

<template>
  <RadioGroupItem
    :class="
      variant === 'tile'
        ? 'ui-choice--tile'
        : variant === 'corner'
          ? 'ui-choice--corner'
          : ['ui-choice', { 'ui-choice--card': variant === 'card' }]
    "
    :value="option.value"
    :disabled="option.disabled ?? false"
    :aria-labelledby="variant === 'tile' || variant === 'corner' ? undefined : labelId"
    :aria-label="variant === 'tile' || variant === 'corner' ? option.label : undefined"
    :title="variant === 'corner' ? option.label : undefined"
    :aria-describedby="option.description ? descriptionId : undefined"
  >
    <slot v-if="variant === 'tile'" />
    <span v-else-if="variant === 'corner'" class="ui-choice__corner" :class="cornerClasses" aria-hidden="true"></span>
    <template v-else>
      <span v-if="variant === 'card' && $slots.preview" class="ui-choice__preview">
        <slot name="preview" />
      </span>
      <span class="ui-choice__row">
        <span class="ui-radio" aria-hidden="true"></span>
        <span class="ui-choice__text">
          <span :id="labelId"
            ><slot>{{ option.label }}</slot></span
          >
          <small v-if="option.description" :id="descriptionId" class="ui-choice__description">{{
            option.description
          }}</small>
        </span>
      </span>
    </template>
  </RadioGroupItem>
</template>
