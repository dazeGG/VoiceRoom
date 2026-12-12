<script setup lang="ts">
import type { AuthUser } from '@/api/auth';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import HatPromo from './HatPromo.vue';
import SupportShortcut from './SupportShortcut.vue';

// The sidebar has room for one dashed card. In the season the New Year hats take the place of
// «Как вам VoiceRoom?»; each card is dismissed on its own and the account remembers both.
defineProps<{ user: AuthUser; compact?: boolean }>();
const myHats = useMyHatsStore();
</script>

<template>
  <HatPromo v-if="myHats.promoVisible" :user="user" :compact="compact" />
  <SupportShortcut
    v-else-if="!myHats.promoHoldsSlot"
    :user-id="user.id"
    :hidden="user.feedbackCardHidden ?? false"
    :compact="compact"
  />
</template>
