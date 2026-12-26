<script setup lang="ts">
// How far an own direct message got: a clock while it is on its way, one check
// once the server has it, two once the other side read it, a warning if it
// could not be sent. Nothing claims delivery: the server does not report it.
import { computed } from 'vue';
import { Check, CheckCheck, CircleAlert, Clock } from '@lucide/vue';
import { iconSm } from '@voiceroom/ui-kit/icon-defaults';
import { t } from '@/shared/i18n';

export type MessageStateValue = 'sending' | 'sent' | 'read' | 'failed';

const { state } = defineProps<{ state: MessageStateValue }>();

const view = computed(() => {
  if (state === 'sending') return { icon: Clock, label: t('Отправляется') };
  if (state === 'sent') return { icon: Check, label: t('Отправлено') };
  if (state === 'read') return { icon: CheckCheck, label: t('Прочитано') };
  return { icon: CircleAlert, label: t('Не отправлено') };
});
</script>

<template>
  <span class="message-state" :class="`message-state--${state}`" role="img" :aria-label="view.label">
    <component :is="view.icon" v-bind="iconSm" aria-hidden="true" />
  </span>
</template>
