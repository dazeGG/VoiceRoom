<script setup lang="ts">
import type { RoomMediaRegion } from '@voiceroom/shared/contracts/rooms';
import Pill from './Pill.vue';
import { SERVER_REGIONS } from './server-region.ts';

defineProps<{ region: RoomMediaRegion | null | undefined }>();
</script>

<template>
  <Pill v-if="region" :tone="SERVER_REGIONS[region].tone" dot compact>{{ SERVER_REGIONS[region].label }}</Pill>
  <span v-else>—</span>
</template>
