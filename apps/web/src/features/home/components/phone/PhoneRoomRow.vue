<script setup lang="ts">
import { Avatar, AvatarStack, Badge, Pressable, usePress } from '@voiceroom/ui-kit/components';
import { iconStroke } from '@voiceroom/ui-kit/icon-defaults';
import { BellOff } from '@lucide/vue';
import { computed, useId, useTemplateRef } from 'vue';
import type { OwnedRoom } from '@/api/auth';
import type { RoomPeerSummary } from '@voiceroom/shared/contracts/realtime';
import EmojiText from '@/shared/chat/EmojiText.vue';
import { formatNumber, t } from '@/shared/i18n';
import { listTime } from '../../model/chat-summary';
import { roomPeerAvatarItems } from '../../model/room-avatars';
import { roomDisplayName } from '../../model/rooms';

const props = defineProps<{ room: OwnedRoom; peers: RoomPeerSummary[]; unread: number; muted: boolean }>();
const emit = defineEmits<{ open: []; menu: [anchor: HTMLElement] }>();
const name = computed(() => roomDisplayName(props.room));
const count = computed(() => Math.max(props.room.peers, props.peers.length));
const captionId = useId();
const root = useTemplateRef<HTMLElement>('root');

function openMenu(): void {
  const anchor = root.value?.querySelector('button');
  if (anchor) emit('menu', anchor);
}
const press = usePress({ onLongPress: openMenu });
</script>

<template>
  <div ref="root" v-bind="press">
    <Pressable
      class="phone-row phone-row--room"
      display="flex"
      inset
      hoverable
      :aria-label="name"
      :aria-describedby="captionId"
      aria-haspopup="menu"
      @click="emit('open')"
      @contextmenu.prevent="openMenu"
    >
      <Avatar
        :name="name"
        :src="room.avatarUrl"
        shape="squircle"
        background="var(--vr-surface-3)"
        foreground="var(--vr-text)"
        :size="48"
      />
      <span class="phone-row__text">
        <span class="phone-row__title">
          <span class="phone-row__name"><EmojiText :text="name" /></span>
          <span v-if="muted" class="phone-row__muted" role="img" :aria-label="t('Уведомления отключены')">
            <BellOff :size="14" :stroke-width="iconStroke" aria-hidden="true" />
          </span>
        </span>
        <span :id="captionId" class="phone-row__caption">
          <span v-if="count > 0" class="phone-row__voice">
            <AvatarStack v-if="peers.length" :items="roomPeerAvatarItems(peers)" :max-avatars="4" :size="20" />
            {{ t('В голосе: {count}', { count: formatNumber(count) }) }}
          </span>
          <template v-else>{{ t('Сейчас никого нет') }}</template>
        </span>
      </span>
      <span class="phone-row__meta">
        <time
          v-if="room.lastMessageAt"
          class="phone-row__time"
          :datetime="new Date(room.lastMessageAt).toISOString()"
          >{{ listTime(room.lastMessageAt) }}</time
        >
        <Badge v-if="unread > 0" :tone="muted ? 'muted' : 'accent'" :count="unread" />
      </span>
    </Pressable>
  </div>
</template>
