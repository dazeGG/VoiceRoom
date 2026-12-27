<script setup lang="ts">
// The face, name and time over one sender's run of messages in a desktop direct
// chat, with the messages beside the face: of a sent run (DmMessageGroup) and of
// one still on its way.
import { computed } from 'vue';
import type { AuthUser } from '@/api/auth';
import type { PublicUser } from '@/api/friends';
import { useHatHint } from '@/entities/hats/hat-hint';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import { badgeOf } from '@/shared/badges';
import EmojiText from '@/shared/chat/EmojiText.vue';
import { t } from '@/shared/i18n';
import { clockTime } from '@/shared/utils/date-format';
import { displayNameOf } from '@/shared/utils/display-name';
import { AccountBadge, Avatar, HatHint, Pressable } from '@voiceroom/ui-kit/components';

const { fromMe, peer, self, createdAt } = defineProps<{
  fromMe: boolean;
  peerId: string;
  peer: PublicUser | null;
  self: AuthUser;
  /** The official VoiceRoom account, drawn with the brand avatar. */
  official: boolean;
  /** When the first message of the run was written. */
  createdAt: number;
}>();

const emit = defineEmits<{ openProfile: [event: MouseEvent] }>();

const myHats = useMyHatsStore();
const { hatHint, hatAction } = useHatHint();
const peerHint = computed(() => hatHint(peer?.hat));
const peerName = computed(() => (peer ? displayNameOf(peer) : ''));
const selfName = computed(() => displayNameOf(self));
const profileLabel = computed(() => (fromMe ? t('Ваш профиль') : t('Профиль {p0}', { p0: peerName.value })));
</script>

<template>
  <div class="dm-group" data-vr-part="message-group" :data-vr-state="fromMe ? 'self' : undefined">
    <Pressable
      display="inline-flex"
      class="dm-group__avatar-button dm-group__trigger"
      aria-haspopup="dialog"
      :aria-label="profileLabel"
      @click="emit('openProfile', $event)"
    >
      <HatHint
        v-slot="{ motion }"
        :hat="fromMe ? undefined : peer?.hat"
        :label="peerHint?.label"
        :rule="peerHint?.rule"
        :action-label="peerHint?.actionLabel"
        :focusable="false"
        @action="hatAction"
      >
        <Avatar
          class="dm-group__avatar"
          data-vr-part="message-avatar"
          :name="fromMe ? selfName : peerName"
          :src="fromMe ? self.avatarUrl : peer?.avatarUrl"
          :color-key="fromMe ? self.avatarColorKey : peer?.avatarColorKey"
          :background="(fromMe ? self.avatarAccent : peer?.avatarAccent) || undefined"
          :brand="!fromMe && official"
          :hat="fromMe ? myHats.shownHat : peer?.hat"
          :hat-motion="motion"
          :size="32"
        />
      </HatHint>
    </Pressable>
    <div class="dm-group__main">
      <div class="dm-group__meta">
        <Pressable
          display="inline-flex"
          class="dm-group__author dm-group__trigger"
          data-vr-part="message-author"
          aria-haspopup="dialog"
          :aria-label="profileLabel"
          @click="emit('openProfile', $event)"
        >
          <EmojiText :text="fromMe ? selfName : peerName" /><AccountBadge :badge="badgeOf(fromMe ? self.id : peerId)" />
        </Pressable>
        <time class="dm-group__time" data-vr-part="message-time" :datetime="new Date(createdAt).toISOString()">{{
          clockTime(createdAt)
        }}</time>
      </div>
      <slot />
    </div>
  </div>
</template>
