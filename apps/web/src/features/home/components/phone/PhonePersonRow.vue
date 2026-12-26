<script setup lang="ts">
import { AccountBadge, Avatar, IconButton, Pressable } from '@voiceroom/ui-kit/components';
import { MessageSquare } from '@lucide/vue';
import { computed } from 'vue';
import type { Friend } from '@/api/friends';
import CallEntryIcon from '@/features/friend-call/CallEntryIcon.vue';
import { useCallEntry } from '@/features/friend-call/use-call-entry';
import { badgeOf } from '@/shared/badges';
import EmojiText from '@/shared/chat/EmojiText.vue';
import { t } from '@/shared/i18n';
import { effectivePresenceStatus, presenceStatusLabel } from '@/shared/presence';
import { displayNameOf } from '@/shared/utils/display-name';

const props = defineProps<{ friend: Friend }>();
const emit = defineEmits<{ open: []; menu: [anchor: HTMLElement] }>();
const name = computed(() => displayNameOf(props.friend.user));
const presence = computed(() =>
  effectivePresenceStatus(props.friend.online, props.friend.user.presenceStatus, props.friend.user.doNotDisturb)
);
const call = useCallEntry(
  () => props.friend.user.id,
  () => props.friend.online
);

function openMenu(event: Event): void {
  if (event.currentTarget instanceof HTMLElement) emit('menu', event.currentTarget);
}
</script>

<template>
  <div class="phone-person">
    <Pressable
      class="phone-row phone-person__main"
      display="flex"
      inset
      hoverable
      :aria-label="name"
      aria-haspopup="menu"
      @click="emit('open')"
      @contextmenu.prevent="openMenu"
    >
      <Avatar
        :name="name"
        :src="friend.user.avatarUrl"
        :color-key="friend.user.avatarColorKey"
        :background="friend.user.avatarAccent"
        :hat="friend.user.hat"
        :online="presence === 'online'"
        :afk="presence === 'away'"
        :dnd="presence === 'dnd'"
        show-dot
        :size="44"
        ring="var(--vr-bg)"
      />
      <span class="phone-row__text">
        <span class="phone-row__title"
          ><span class="phone-row__name"><EmojiText :text="name" /></span
          ><AccountBadge :badge="badgeOf(friend.user.id)"
        /></span>
        <span class="phone-row__caption">{{ presenceStatusLabel(presence) }}</span>
      </span>
    </Pressable>
    <IconButton :label="t('Написать')" :size="44" @click="emit('open')"
      ><MessageSquare aria-hidden="true"
    /></IconButton>
    <IconButton
      v-if="call.visible"
      :label="call.label"
      :tooltip-description="call.description"
      :size="44"
      :disabled="call.disabled"
      @click="call.open()"
      ><CallEntryIcon :mode="call.mode"
    /></IconButton>
  </div>
</template>
