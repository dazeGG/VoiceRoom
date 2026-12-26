<script setup lang="ts">
import { ChevronRight } from '@lucide/vue';
import { useId } from 'vue';
import { iconSm } from '../../icon-defaults';
import type { SettingRowProps } from './types';

withDefaults(defineProps<SettingRowProps>(), { chevron: true, tone: 'default' });
const emit = defineEmits<{ activate: [event: MouseEvent] }>();
const id = useId();
</script>

<template>
  <component
    :is="interactive ? 'button' : 'div'"
    class="ui-setting"
    :class="{
      'ui-setting--stacked': stacked,
      'ui-setting--interactive': interactive,
      'ui-setting--centered': centered,
      'ui-setting--danger': tone === 'danger'
    }"
    :type="interactive ? 'button' : undefined"
    :disabled="interactive ? disabled : undefined"
    :aria-describedby="interactive && (description || $slots.description) ? `${id}-description` : undefined"
    :aria-labelledby="interactive ? `${id}-title${value ? ` ${id}-value` : ''}` : undefined"
    @click="interactive && emit('activate', $event)"
  >
    <component :is="interactive ? 'span' : 'div'" v-if="$slots.leading" class="ui-setting__leading">
      <slot name="leading" />
    </component>
    <component :is="interactive ? 'span' : 'div'" class="ui-setting__text">
      <component
        :is="interactive ? 'span' : 'div'"
        v-if="label || $slots.title"
        :id="`${id}-title`"
        class="ui-setting__title"
      >
        <slot name="title">{{ label }}</slot>
      </component>
      <component
        :is="interactive ? 'span' : 'div'"
        v-if="description || $slots.description"
        :id="`${id}-description`"
        class="ui-setting__description"
      >
        <slot name="description">{{ description }}</slot>
      </component>
    </component>
    <span v-if="value" :id="`${id}-value`" class="ui-setting__value">{{ value }}</span>
    <component :is="interactive ? 'span' : 'div'" v-if="$slots.control" class="ui-setting__control">
      <slot name="control" />
    </component>
    <ChevronRight
      v-if="interactive && chevron && !centered"
      v-bind="iconSm"
      class="ui-setting__chevron"
      aria-hidden="true"
    />
  </component>
</template>
