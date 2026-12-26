<script setup lang="ts">
import { Button, formatCallClock, useCallClock } from '@voiceroom/ui-kit/components';
import { iconSm } from '@voiceroom/ui-kit/icon-defaults';
import { Phone } from '@lucide/vue';
import { computed } from 'vue';
import { t } from '@/shared/i18n';
import type { ActiveVoice } from '../../model/active-voice';

const props = defineProps<{ voice: ActiveVoice }>();
const elapsed = useCallClock(() => props.voice.friendCall?.since, 'since');
const clock = computed(() =>
  props.voice.friendCall ? formatCallClock(Math.floor(elapsed.value / 1000), true) : props.voice.roomName
);
</script>

<template>
  <Button class="phone-call-bar" variant="highlight" size="lg" layout="spaced" @click="voice.open">
    <template #icon><Phone v-bind="iconSm" aria-hidden="true" /></template>
    <span class="phone-call-bar__label">{{ t('Вернуться к звонку') }}</span>
    <span class="phone-call-bar__meta">{{ clock }}</span>
  </Button>
</template>
