<script setup lang="ts">
import type { RoomMediaRegion } from '@voiceroom/shared/contracts/rooms';
import { Badge } from '@voiceroom/ui-kit/components';
import { SERVER_REGIONS } from './server-region.ts';

defineProps<{ region: RoomMediaRegion | null | undefined }>();
</script>

<template>
  <Badge v-if="region" :tone="SERVER_REGIONS[region].tone" variant="label">{{ SERVER_REGIONS[region].label }}</Badge>
  <span v-else>—</span>
</template>
