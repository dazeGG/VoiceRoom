<script setup lang="ts" generic="T extends string">
import { TabsList, TabsRoot, TabsTrigger } from 'reka-ui';
import { computed, useId } from 'vue';
import { formatNumber } from '../../i18n';
import type { TabsProps } from './types';

const props = withDefaults(defineProps<TabsProps<T>>(), { variant: 'line', stretch: false });
const value = defineModel<T>({ required: true });
const countId = useId();
// Tabs that are links keep focus and selection apart: arrow keys move focus, Enter or a click selects.
const linked = computed(() => props.items.some((item) => item.href));

/** A plain click on a link tab selects it through the model; a modified one is left to the browser. */
function keepOnPage(event: MouseEvent, href: string | undefined): void {
  if (!href || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
}

/**
 * Reka selects on any left mousedown but a Ctrl one; for a link tab a click with Meta, Shift or Alt is the browser's
 * (a new tab or window), so the page must stay. Marking the event handled makes Reka skip it.
 */
function holdModified(event: MouseEvent, href: string | undefined): void {
  if (href && event.button === 0 && (event.metaKey || event.shiftKey || event.altKey)) event.preventDefault();
}

function select(next: string | number): void {
  const item = props.items.find(({ value }) => value === next);
  if (item) value.value = item.value;
}
</script>

<template>
  <TabsRoot
    class="ui-tabs"
    :model-value="value"
    :activation-mode="linked ? 'manual' : 'automatic'"
    @update:model-value="select"
  >
    <TabsList
      class="ui-tabs__list"
      :class="{
        'ui-tabs__list--line': variant === 'line',
        'ui-tabs__list--stretch': stretch,
        'ui-segment': variant === 'segmented'
      }"
      :aria-label="label"
      loop
    >
      <TabsTrigger
        v-for="(item, index) in items"
        :key="item.value"
        :value="item.value"
        :as="item.href ? 'a' : 'button'"
        :disabled="item.disabled ?? false"
        class="ui-tabs__tab"
        :class="{ 'ui-segment__item': variant === 'segmented' }"
        v-bind="{
          ...(item.href && { href: item.href }),
          ...(item.id && { id: item.id }),
          ...(item.panelId && { 'aria-controls': item.panelId })
        }"
        :aria-describedby="item.count === undefined ? undefined : countId + '-' + index"
        @mousedown.capture="holdModified($event, item.href)"
        @click="keepOnPage($event, item.href)"
      >
        {{ item.label }}
        <span
          v-if="item.count !== undefined"
          :id="countId + '-' + index"
          class="ui-segment__count"
          aria-hidden="true"
          >{{ formatNumber(item.count) }}</span
        >
        <span
          v-if="item.dot || item.error"
          class="ui-segment__dot"
          :class="{ 'ui-tabs__dot--error': item.error }"
          aria-hidden="true"
        ></span>
      </TabsTrigger>
    </TabsList>
    <slot />
  </TabsRoot>
</template>
