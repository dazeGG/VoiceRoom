<script setup lang="ts" generic="Payload">
// The messages of an outbox at the foot of a chat: dimmed while on their
// way, and with their error and a way to send again or drop when they fail.
import { Button } from '@voiceroom/ui-kit/components';
import { t } from '@/shared/i18n';
import { usePhoneTextSizeStore } from './phone-text-size.store';
import MessageState from './MessageState.vue';
import type { Outgoing } from './outbox';

withDefaults(
  defineProps<{
    items: Outgoing<Payload>[];
    textOf: (payload: Payload) => string;
    attachmentsOf?: (payload: Payload) => number;
    /** Direct chats mark a message on its way with a clock. Without it the words say so. */
    states?: boolean | undefined;
    /** Own bubbles on the right. */
    phone?: boolean | undefined;
  }>(),
  { attachmentsOf: () => 0, states: false, phone: false }
);

const textSize = usePhoneTextSizeStore();
const emit = defineEmits<{ retry: [localId: string]; discard: [localId: string] }>();
</script>

<template>
  <ol
    v-if="items.length"
    class="outgoing-messages"
    :class="{ 'outgoing-messages--phone': phone }"
    :style="phone ? textSize.style : undefined"
    :aria-label="t('Неотправленные сообщения')"
  >
    <li
      v-for="item in items"
      :key="item.localId"
      class="outgoing-messages__item"
      :class="{
        'outgoing-messages__item--failed': item.state === 'failed',
        'outgoing-messages__item--marked': states && !phone
      }"
      :data-outgoing-id="item.localId"
    >
      <div class="outgoing-messages__bubble" data-vr-part="message">
        <p v-if="textOf(item.payload)" class="outgoing-messages__text">{{ textOf(item.payload) }}</p>
        <p v-if="attachmentsOf(item.payload)" class="outgoing-messages__meta">
          {{ t('Вложений:') }} {{ attachmentsOf(item.payload) }}
        </p>
        <span v-if="phone && item.state !== 'failed'" class="outgoing-messages__state">
          <MessageState state="sending" />
        </span>
        <span
          v-else-if="states && !phone"
          class="message-bubble__state message-bubble__state--shown"
          :role="item.state === 'failed' ? undefined : 'status'"
        >
          <MessageState :state="item.state === 'failed' ? 'failed' : 'sending'" />
        </span>
      </div>
      <div v-if="item.state === 'failed'" class="outgoing-messages__status" role="alert">
        <MessageState v-if="phone" state="failed" />
        <span v-if="phone">{{ t('Не отправлено') }}</span>
        <span v-else>{{ t('Не отправлено:') }} {{ item.error }}</span>
        <Button variant="ghost" :size="phone ? 'md' : 'sm'" @click="emit('retry', item.localId)">{{
          t('Повторить')
        }}</Button>
        <Button variant="ghost" :size="phone ? 'md' : 'sm'" @click="emit('discard', item.localId)">{{
          t('Удалить')
        }}</Button>
      </div>
      <div v-else-if="!states" class="outgoing-messages__status" role="status">{{ t('Отправляется…') }}</div>
    </li>
  </ol>
</template>
