<script setup lang="ts">
import { ToolbarButton } from 'reka-ui';
import { inject } from 'vue';
import IconButton from '../IconButton/IconButton.vue';
import type { IconButtonProps } from '../IconButton/types';
import { contextMenuSheetKey } from './presentation';

defineProps<Pick<IconButtonProps, 'label' | 'disabled'> & { pressed?: boolean }>();
const emit = defineEmits<{ click: [event: MouseEvent] }>();
const sheet = inject(contextMenuSheetKey, undefined);
</script>

<template>
  <ToolbarButton as-child :disabled="disabled">
    <IconButton
      :label="label"
      :disabled="disabled"
      :aria-pressed="pressed"
      :size="sheet ? 44 : 32"
      :tooltip="!sheet"
      @click="emit('click', $event)"
      ><slot
    /></IconButton>
  </ToolbarButton>
</template>
