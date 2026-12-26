<script setup lang="ts">
import { IconButton, Avatar, Pressable, ControlGroup } from '@voiceroom/ui-kit/components';
import { t } from '@/shared/i18n';
import { ChevronLeft, LayoutGrid, Link, MessageSquare, Users } from '@lucide/vue';
import { computed } from 'vue';
import { useSessionStore } from '@/features/auth/session.store';
import { isRecord } from '@voiceroom/shared/guards';
import { state as roomClientState } from '@voiceroom/call/engine/core/room-runtime.store';
import { showToast } from '@voiceroom/call/engine/ui/toast';
import { useMobileCallUiStore } from '@/features/room/mobile-call-ui.store';
import { useParticipantsUiStore } from '@voiceroom/call/engine/core/participants-ui.store';
import { useRoomPanelToggleStore } from '@/features/room/room-panel-toggle.store';
import { useVoiceSessionStore } from '@voiceroom/call/engine/core/voice-session.store';
import { copyText } from '@/shared/utils/clipboard';
import EmojiText from '@/shared/chat/EmojiText.vue';
import type { CallSnapshot } from '@voiceroom/shared/contracts/rings';
import { useRoomShell } from '@/features/room/shell';
import RoomCallTimer from './RoomCallTimer.vue';
import RoomMediaRegionControl from './RoomMediaRegionControl.vue';

const props = defineProps<{
  duo?: boolean;
  friendCall?: { peer: CallSnapshot['caller']; subtitle: string; timed: boolean };
}>();
const roomShell = useRoomShell();
const emit = defineEmits<{ back: []; messages: []; 'media-settings-open-change': [open: boolean] }>();

const mobileCall = useMobileCallUiStore();
const participantsUi = useParticipantsUiStore();
const panels = useRoomPanelToggleStore();
const voiceSession = useVoiceSessionStore();
const session = useSessionStore();
const guest = computed(() => !session.user);

// The friend's hat comes from their seat in the call: a ring carries none.
const friendPeerHat = computed(() => {
  const peerId = props.friendCall?.peer.id;
  if (!peerId) return null;
  for (const seat of roomClientState.peers.values()) if (seat.accountUserId === peerId) return seat.hat;
  return null;
});
const heading = computed(() => roomClientState.roomName || roomClientState.roomId);
const unread = computed(() => panels.getRoomUnreadCount());
const viewLabel = computed(() => (mobileCall.view === 'grid' ? t('Фокус на говорящем') : t('Сетка')));

// A phone shares the room through its own sheet (messengers, AirDrop); where
// there is none the link goes to the clipboard.
async function invite(): Promise<void> {
  const url = `${window.location.origin}/r/${encodeURIComponent(roomClientState.roomId)}`;
  if (!guest.value && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title: heading.value, url });
      return;
    } catch (error) {
      // Closing the sheet is a choice, not a failure.
      if (isRecord(error) && error.name === 'AbortError') return;
    }
  }
  try {
    await copyText(url);
    showToast(t('Ссылка скопирована'));
  } catch {
    showToast(t('Не удалось скопировать'));
  }
}

function handleInviteClick(): void {
  void invite();
}
</script>

<template>
  <header v-if="friendCall" class="mobile-call-topbar mobile-call-topbar--friend" data-vr-part="topbar">
    <IconButton :label="t('Назад')" :size="44" @click="emit('back')">
      <ChevronLeft aria-hidden="true" />
    </IconButton>
    <Avatar
      :name="friendCall.peer.displayName"
      :src="friendCall.peer.avatarUrl"
      :color-key="friendCall.peer.avatarColorKey"
      :background="friendCall.peer.avatarAccent || undefined"
      :hat="friendPeerHat"
      :size="32"
    />
    <div class="mobile-call-topbar__copy">
      <h1 class="mobile-call-topbar__title"><EmojiText :text="friendCall.peer.displayName" /></h1>
      <p class="mobile-call-topbar__meta" :role="friendCall.timed ? 'timer' : undefined">
        {{ friendCall.subtitle }}
      </p>
    </div>
    <IconButton :label="t('Открыть личные сообщения')" :size="44" @click="emit('messages')">
      <MessageSquare aria-hidden="true" />
    </IconButton>
  </header>
  <header v-else :class="['mobile-call-topbar', { 'mobile-call-topbar--duo': duo }]" data-vr-part="topbar">
    <IconButton v-if="roomShell.back" :label="t('Назад')" :size="44" @click="roomShell.back?.()">
      <ChevronLeft aria-hidden="true" />
    </IconButton>
    <component
      :is="guest ? 'div' : Pressable"
      class="mobile-call-topbar__room"
      :aria-label="guest ? undefined : t('Пригласить в «{p0}»', { p0: heading })"
      @click="guest ? undefined : handleInviteClick()"
    >
      <Avatar
        :name="heading"
        :src="roomClientState.roomAvatarUrl || null"
        shape="squircle"
        background="var(--vr-surface-3)"
        :size="36"
      />
      <span class="mobile-call-topbar__copy">
        <span class="mobile-call-topbar__title">{{ heading }}</span>
        <span class="mobile-call-topbar__meta">
          <RoomCallTimer />
          <span v-if="voiceSession.roomActiveSince" class="mobile-call-topbar__dot" aria-hidden="true">·</span>
          <span>{{ participantsUi.getParticipantCount() }} {{ t('в звонке') }}</span>
        </span>
      </span>
    </component>
    <ControlGroup class="room-panel-switches mobile-call-topbar__actions" :label="t('Звонок')">
      <IconButton
        v-if="guest"
        class="room-panel-switches__button"
        :label="t('Скопировать ссылку')"
        :size="44"
        @click="handleInviteClick"
      >
        <Link aria-hidden="true" />
      </IconButton>
      <IconButton
        v-if="!duo"
        class="room-panel-switches__button mobile-call-topbar__view"
        :label="viewLabel"
        :size="44"
        @click="mobileCall.toggleMobileCallView"
      >
        <!-- One big frame over three small ones: the focus layout. -->
        <svg
          v-if="mobileCall.view === 'grid'"
          width="18"
          height="18"
          viewBox="0 0 18 18"
          fill="none"
          aria-hidden="true"
        >
          <rect x="1.5" y="1.5" width="15" height="9.5" rx="2" stroke="currentColor" stroke-width="1.6" />
          <rect x="1.5" y="13" width="4" height="3.5" rx="1" fill="currentColor" />
          <rect x="7" y="13" width="4" height="3.5" rx="1" fill="currentColor" />
          <rect x="12.5" y="13" width="4" height="3.5" rx="1" fill="currentColor" />
        </svg>
        <LayoutGrid v-else aria-hidden="true" />
      </IconButton>
      <IconButton
        class="room-panel-switches__button"
        :label="t('Чат')"
        :aria-pressed="panels.isRoomPanelOpen('chat')"
        :dot="unread > 0"
        :size="44"
        @click="panels.toggleRoomPanel('chat')"
      >
        <MessageSquare aria-hidden="true" />
      </IconButton>
      <IconButton
        v-if="roomClientState.roomIsStatic"
        class="room-panel-switches__button"
        :label="t('Участники')"
        :aria-pressed="panels.isRoomPanelOpen('participants')"
        :size="44"
        @click="panels.toggleRoomPanel('participants')"
      >
        <Users aria-hidden="true" />
      </IconButton>
      <RoomMediaRegionControl
        v-if="roomClientState.roomId"
        :key="roomClientState.roomId"
        :room-id="roomClientState.roomId"
        size="lg"
        @open-change="emit('media-settings-open-change', $event)"
      />
    </ControlGroup>
  </header>
</template>
