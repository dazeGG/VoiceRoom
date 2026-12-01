<script setup lang="ts">
import { computed } from 'vue';
import { Badge, SegmentControl } from '@voiceroom/ui-kit/components';
import { SERVER_REGIONS, type RegionSelection } from './server-region.ts';

const props = withDefaults(defineProps<{ value: RegionSelection; label: string; allLabel?: string }>(), {
  allLabel: 'Все серверы'
});
const emit = defineEmits<{ change: [value: RegionSelection] }>();
const options = computed<{ value: RegionSelection; label: string }[]>(() => [
  { value: 'all', label: props.allLabel },
  { value: 'spb', label: SERVER_REGIONS.spb.label },
  { value: 'moscow', label: SERVER_REGIONS.moscow.label }
]);
</script>

<template>
  <!-- @vue-generic {RegionSelection} -->
  <SegmentControl
    :value="value"
    :options="options"
    v-bind="{ ariaLabel: label }"
    size="sm"
    @change="emit('change', $event)"
  >
    <template #suffix="{ option }">
      <Badge v-if="option.value !== 'all'" :tone="SERVER_REGIONS[option.value].tone" variant="dot" />
    </template>
  </SegmentControl>
</template>
