<script setup lang="ts">
import { computed } from 'vue';
import { t } from '@/shared/i18n';
import MidnightHatCard from '../new-year/MidnightHatCard.vue';
import MidnightStrip from '../new-year/MidnightStrip.vue';
import { useMidnightStore } from '../new-year/midnight.store';

// The row of the greeting over the tiles: the strip while the tiles stay, then the banner.
// It takes its own space. A guest's banner is the offer in RoomCtaSlot.
const midnight = useMidnightStore();

const strip = computed(
  () => (midnight.phase === 'count' || midnight.phase === 'greeting') && midnight.layout === 'strip'
);
const banner = computed(() => midnight.phase === 'banner' && midnight.hat !== 'guest' && midnight.hat !== 'none');
// One live region for the whole greeting, so folding into the banner does not read it again. It keeps
// its first words: the text on screen follows who joins and leaves, and each change would be read out.
const announcement = computed<string | null>((spoken) => {
  if (midnight.phase === 'idle') return null;
  if (midnight.phase === 'count') return '';
  return spoken || `${t('С Новым годом')}. ${midnight.text}`;
});
</script>

<template>
  <span v-if="announcement !== null" class="midnight-announcer" role="status">{{ announcement }}</span>
  <div v-if="strip || banner" class="room-page__midnight">
    <MidnightStrip v-if="strip" />
    <MidnightHatCard v-else placement="banner" @dismiss="midnight.dismiss" />
  </div>
</template>
