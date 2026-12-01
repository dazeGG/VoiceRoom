<script setup lang="ts">
import { computed } from 'vue';
import { state } from '@voiceroom/call/engine/core/room-runtime.store';
import {
  getScreenParticipants,
  getScreenStreamForParticipant,
  hasStreamTilePreview,
  isScreenSubscribed,
  isStreamTileCollapsed
} from '@voiceroom/call/engine/ui/screen-view';
import { useScreenUiStore } from '@voiceroom/call/engine/core/screen-ui.store';
import StreamTile from './StreamTile.vue';

const screenUi = useScreenUiStore();

const tiles = computed(() => {
  // Streams change in place, which only the revision announces; it never is negative.
  if (screenUi.revision < 0) return [];
  // Your own stream leads the others; the rest keep the order they started in.
  return getScreenParticipants()
    .filter((participant) => participant.id !== state.viewedScreenPeerId)
    .sort((first, second) => Number(second.isLocal) - Number(first.isLocal));
});
</script>

<template>
  <StreamTile
    v-for="participant in tiles"
    :key="participant.id"
    :participant="participant"
    :has-preview="hasStreamTilePreview(participant)"
    :is-collapsed="isStreamTileCollapsed(participant)"
    :is-subscribed="isScreenSubscribed(participant.id)"
    :stream="getScreenStreamForParticipant(participant)"
  />
</template>
