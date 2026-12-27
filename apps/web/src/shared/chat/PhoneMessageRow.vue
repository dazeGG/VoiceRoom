<script setup lang="ts">
// One message of a phone chat: swipe it left to reply, hold it for its menu,
// tap it twice for a heart. The same actions are in the menu, which a mouse
// opens with a right click.
import { Reply } from '@lucide/vue';
import { SwipeReply, usePress } from '@voiceroom/ui-kit/components';

import { usePhoneTextSizeStore } from './phone-text-size.store';

const textSize = usePhoneTextSizeStore();
const props = defineProps<{
  own: boolean;
  /** The last message of its author's run, which gets the tail corner. */
  last: boolean;
  /** System cards (invitations) take no reply and no menu. */
  inert?: boolean | undefined;
  canReply?: boolean | undefined;
}>();

const emit = defineEmits<{ menu: [event: MouseEvent]; reply: []; heart: [] }>();

const press = usePress({
  onLongPress: (event) => emit('menu', event),
  onDoubleTap: () => emit('heart'),
  disabled: () => Boolean(props.inert)
});

function onContextmenu(event: MouseEvent): void {
  if (props.inert) return;
  press.onContextmenu(event);
  if (!event.defaultPrevented) emit('menu', event);
}
</script>

<template>
  <SwipeReply :disabled="inert || !canReply" @trigger="emit('reply')">
    <div
      class="phone-message"
      :style="textSize.style"
      :class="{ 'phone-message--own': own, 'phone-message--last': last }"
    >
      <div class="phone-message__press" v-bind="{ ...press, onContextmenu }">
        <slot />
      </div>
    </div>
    <template #icon><Reply aria-hidden="true" /></template>
  </SwipeReply>
</template>
