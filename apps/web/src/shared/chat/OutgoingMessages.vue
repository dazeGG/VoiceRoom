<script setup lang="ts" generic="Payload extends OutgoingPayload">
// The messages of an outbox at the foot of a chat: dimmed while on their
// way, and with their error and a way to send again or drop when they fail.
import { Button } from '@voiceroom/ui-kit/components';
import { computed } from 'vue';
import { t } from '@/shared/i18n';
import { usePhoneTextSizeStore } from './phone-text-size.store';
import MessageState from './MessageState.vue';
import OutgoingBubble from './OutgoingBubble.vue';
import { notYetShown, type Outgoing, type OutgoingPayload, type OutgoingRow, type ShownMessage } from './outbox';

const props = withDefaults(
  defineProps<{
    items: Outgoing<Payload>[];
    /** The own messages the chat shows. */
    messages?: readonly ShownMessage[];
    /** The first one goes on in the own run right above it. */
    continues?: boolean | undefined;
    /** Direct chats mark a message on its way with a clock. Rooms only say so to a screen reader. */
    states?: boolean | undefined;
    /** Own bubbles on the right. */
    phone?: boolean | undefined;
  }>(),
  { messages: () => [], continues: false, states: false, phone: false }
);

const slots = defineSlots<{
  /** The first row when it starts a run: the chat puts its day line and run header around it. */
  run?: (props: { row: OutgoingRow }) => unknown;
}>();

const pending = computed(() => notYetShown(props.items, props.messages));
const opensRun = (index: number): boolean => index === 0 && !props.continues && Boolean(slots.run);

const rowOf = (item: Outgoing<Payload>): OutgoingRow => ({
  attachments: item.attachments,
  uncopied: item.attachments.length ? 0 : (item.payload.attachmentIds?.length ?? 0),
  text: item.payload.text,
  content: item.payload.content,
  reply: item.reply,
  createdAt: item.createdAt,
  dm: props.states,
  phone: props.phone,
  failed: item.state === 'failed'
});

const textSize = usePhoneTextSizeStore();
const emit = defineEmits<{ retry: [localId: string]; discard: [localId: string] }>();
</script>

<template>
  <ol
    v-if="pending.length"
    class="outgoing-messages"
    :class="{ 'outgoing-messages--phone': phone, 'outgoing-messages--continues': continues }"
    :style="phone ? textSize.style : undefined"
    :aria-label="t('Неотправленные сообщения')"
  >
    <li
      v-for="(item, index) in pending"
      :key="item.localId"
      class="outgoing-messages__item"
      :class="{
        'outgoing-messages__item--failed': item.state === 'failed',
        'outgoing-messages__item--opens-run': opensRun(index)
      }"
      :data-outgoing-id="item.localId"
    >
      <div v-if="opensRun(index)" class="outgoing-messages__run">
        <slot name="run" :row="rowOf(item)" />
      </div>
      <OutgoingBubble v-else v-bind="rowOf(item)" />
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
      <!-- The dimming shows it; a line of its own would leave with the server's copy. -->
      <div v-else-if="!states" class="outgoing-messages__announcement" role="status">{{ t('Отправляется…') }}</div>
    </li>
  </ol>
</template>
