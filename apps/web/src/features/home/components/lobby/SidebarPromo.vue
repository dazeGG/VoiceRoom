<script setup lang="ts">
import { ref } from 'vue';
import type { AuthUser } from '@/api/auth';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import AnimationsNotice from './AnimationsNotice.vue';
import HatPromo from './HatPromo.vue';
import SupportShortcut from './SupportShortcut.vue';

// The sidebar has room for one dashed card. In the season the New Year hats take the place of
// «Как вам VoiceRoom?»; each card is dismissed on its own and the account remembers both.
// The notice about slow animations goes before them; closing it brings no other card until the next visit.
defineProps<{
  user: AuthUser;
  compact?: boolean;
  /** A phone gets no advice about a slow computer. */
  phone?: boolean;
}>();
const myHats = useMyHatsStore();
const appearance = useAppearanceStore();
const noticeClosed = ref(false);
</script>

<template>
  <AnimationsNotice v-if="!compact && !phone && appearance.animationsNoticeVisible" @close="noticeClosed = true" />
  <HatPromo v-else-if="!noticeClosed && myHats.promoVisible" :user="user" :compact="compact" />
  <SupportShortcut
    v-else-if="!noticeClosed && !myHats.promoHoldsSlot"
    :user-id="user.id"
    :hidden="user.feedbackCardHidden ?? false"
    :compact="compact"
  />
</template>
