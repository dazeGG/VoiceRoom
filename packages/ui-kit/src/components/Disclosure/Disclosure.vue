<script setup lang="ts">
import { finishPresenceLeave } from '../overlay-motion';
import { ChevronRight } from '@lucide/vue';
import { CollapsibleContent, CollapsibleRoot, CollapsibleTrigger } from 'reka-ui';
import type { DisclosureProps } from './types';

withDefaults(defineProps<DisclosureProps>(), { count: undefined, note: undefined, defaultOpen: false });
// Left alone it keeps its own state; bind it to open the part from outside, such as to show an error inside.
const open = defineModel<boolean | undefined>('open', { default: undefined });
</script>

<template>
  <CollapsibleRoot
    v-slot="{ open: expanded }"
    v-bind="open === undefined ? {} : { open }"
    :default-open="defaultOpen"
    class="ui-disclosure"
    @update:open="open = $event"
  >
    <CollapsibleTrigger class="ui-disclosure__trigger">
      <ChevronRight class="ui-disclosure__chevron" aria-hidden="true" />
      <span class="ui-disclosure__title">{{ title }}</span>
      <span v-if="count !== undefined" class="ui-disclosure__count">{{ count }}</span>
      <!-- The space keeps the title and the note two words apart in the accessible name. -->
      <template v-if="note"
        >{{ ' ' }}<span class="ui-disclosure__note">{{ note }}</span></template
      >
    </CollapsibleTrigger>
    <CollapsibleContent
      class="ui-disclosure__content"
      :class="{ 'ui-disclosure__content--collapsed': !expanded }"
      :inert="!expanded"
      @leave="finishPresenceLeave"
      ><slot
    /></CollapsibleContent>
  </CollapsibleRoot>
</template>
