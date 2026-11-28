<script setup lang="ts">
import { ChevronRight } from '@lucide/vue';
import { CollapsibleContent, CollapsibleRoot, CollapsibleTrigger } from 'reka-ui';
import type { DisclosureProps } from './types';

withDefaults(defineProps<DisclosureProps>(), { count: undefined, defaultOpen: false });
</script>

<template>
  <CollapsibleRoot :default-open="defaultOpen" class="ui-disclosure">
    <CollapsibleTrigger class="ui-disclosure__trigger">
      <ChevronRight class="ui-disclosure__chevron" aria-hidden="true" />
      <span class="ui-disclosure__title">{{ title }}</span>
      <span v-if="count !== undefined" class="ui-disclosure__count">{{ count }}</span>
    </CollapsibleTrigger>
    <CollapsibleContent class="ui-disclosure__content"><slot /></CollapsibleContent>
  </CollapsibleRoot>
</template>
