<script setup lang="ts">
import {
  IconButton,
  Tooltip,
  DropdownMenu,
  MenuSeparator,
  MenuItem,
  MenuLabel,
  Button,
  ControlGroup
} from '@voiceroom/ui-kit/components';
import { t } from '@/shared/i18n';
import { ChevronLeft, Link, MessageSquare, UserPlus, Users } from '@lucide/vue';
import { computed } from 'vue';
import { useSessionStore } from '@/features/auth/session.store';
import Topbar from '@/shared/components/Topbar.vue';
import { RoomInviteFriendList, RoomMenu } from '@/shared/components/room-menu';
import { iconMd, iconSm } from '@voiceroom/ui-kit/icon-defaults';
import { usePhoneLayout } from '@/platform/phone-layout';
import { copyText } from '@/shared/utils/clipboard';
import { state as roomClientState } from '@voiceroom/call/engine/core/room-runtime.store';
import { getConnectionStatusView } from '@voiceroom/call/engine/ui/status';
import { showToast } from '@voiceroom/call/engine/ui/toast';
import { useParticipantsUiStore } from '@voiceroom/call/engine/core/participants-ui.store';
import { useRoomPanelToggleStore } from '../room-panel-toggle.store';
import { useMobileCallUiStore } from '../mobile-call-ui.store';
import RoomVoiceFailure from './RoomVoiceFailure.vue';
import { useCallPageStore } from '@voiceroom/call/engine/core/call-page.store';
import { useRoomSettingsStore } from '../room-settings.store';
import { useRoomShell } from '../shell';
import { useRoomSocial } from '../social';
import NewYearTimer from '../new-year/NewYearTimer.vue';
import RoomCallTimer from './RoomCallTimer.vue';
import RoomMediaRegionControl from './RoomMediaRegionControl.vue';

defineProps<{ languageInSettings?: boolean }>();

const social = useRoomSocial();
const session = useSessionStore();
const shell = useRoomShell();
const { sideways } = usePhoneLayout();
const page = useCallPageStore();
const roomSettingsUi = useRoomSettingsStore();
const panelToggle = useRoomPanelToggleStore();
const participantsUi = useParticipantsUiStore();
const mobileCall = useMobileCallUiStore();

const connection = computed(() => getConnectionStatusView());
const voiceFailed = computed(() => page.screen === 'room' && roomClientState.voiceRecoveryFailed);
const guest = computed(() => !session.user);

// Heading content is derived from the reactive room state — the room client
// populates roomClientState.room* on join/rename.
const heading = computed(() => roomClientState.roomName || roomClientState.roomId);
const roomAccountIds = computed(
  () =>
    new Set(
      participantsUi
        .getSortedParticipants()
        .map((participant) => participant.accountUserId)
        .filter(Boolean)
    )
);
const roomUnreadCount = computed(() => panelToggle.getRoomUnreadCount());
const chatActive = computed(() => panelToggle.isRoomPanelOpen('chat'));
const participantsActive = computed(() => panelToggle.isRoomPanelOpen('participants'));

async function copyInviteLink(close?: () => void): Promise<void> {
  try {
    await copyText(`${window.location.origin}/r/${encodeURIComponent(roomClientState.roomId)}`);
    showToast(t('Ссылка скопирована'));
  } catch {
    showToast(t('Не удалось скопировать'));
  }
  close?.();
}

function notifyRoomsChanged(): void {
  shell.roomsChanged(roomClientState.roomId);
}
</script>

<template>
  <Topbar
    data-vr-part="topbar"
    :label="t('Новая голосовая комната')"
    reload
    :show-language="!languageInSettings && session.loaded && guest && page.screen !== 'room'"
  >
    <div class="room-topbar__heading" :aria-label="t('Комната')" :hidden="page.screen !== 'room'">
      <div class="room-topbar__heading-main">
        <!-- A phone on its side has this bar and no sidebar: the way back to its lists. -->
        <IconButton v-if="shell.back && sideways" :label="t('Назад')" :size="44" @click="shell.back()">
          <ChevronLeft aria-hidden="true" />
        </IconButton>
        <RoomMenu
          :room-id="roomClientState.roomId"
          :name="heading"
          :avatar-url="roomClientState.roomAvatarUrl"
          :avatar-size="40"
          trigger-class="room-topbar__heading-trigger"
          title-class="room-topbar__heading-title"
          chevron-class="room-topbar__heading-chevron"
          heading
          heading-class="room-topbar__heading-title-wrap"
          :relationship="roomSettingsUi.isOwner ? 'owner' : 'bookmarked'"
          :on-open-settings="roomSettingsUi.isOwner ? roomSettingsUi.openRoomSettings : undefined"
          :show-notification-controls="Boolean(roomClientState.self?.accountUserId)"
          @rooms-changed="notifyRoomsChanged"
          @toast="showToast"
        >
          <template v-if="!guest" #inviteContent="{ close }">
            <RoomInviteFriendList
              :friends="social.friends()"
              :room-id="roomClientState.roomId"
              :present-user-ids="roomAccountIds"
              @close="close"
              @toast="showToast"
            />
          </template>
        </RoomMenu>
        <RoomCallTimer />
      </div>

      <div class="room-topbar__heading-actions">
        <NewYearTimer v-if="!mobileCall.isMobileCallActive()" variant="topbar" />
        <RoomMediaRegionControl
          v-if="page.screen === 'room' && roomClientState.roomId && !mobileCall.isMobileCallActive()"
          :key="roomClientState.roomId"
          :room-id="roomClientState.roomId"
        />
        <Tooltip v-if="guest" :text="t('Скопировать ссылку')" side="bottom">
          <Button
            variant="outline"
            :aria-label="t('Скопировать ссылку')"
            size="md"
            class="room-topbar__invite-button"
            @click="void copyInviteLink()"
          >
            <template #icon><Link v-bind="iconSm" aria-hidden="true" /></template>
            <span class="room-topbar__invite-label">{{ t('Скопировать ссылку') }}</span>
          </Button>
        </Tooltip>
        <DropdownMenu v-else :aria-label="t('Пригласить в комнату')">
          <template #trigger>
            <Tooltip :text="t('Пригласить')" side="bottom"
              ><Button variant="outline" :aria-label="t('Пригласить')" size="md" class="room-topbar__invite-button">
                <template #icon><UserPlus v-bind="iconSm" aria-hidden="true" /></template>
                <span class="room-topbar__invite-label">{{ t('Пригласить') }}</span>
              </Button></Tooltip
            >
          </template>
          <template #content="{ close }">
            <MenuItem :label="t('Скопировать ссылку')" @select.prevent="void copyInviteLink(close)">
              <template #icon><Link v-bind="iconMd" aria-hidden="true" /></template>
            </MenuItem>
            <template v-if="!guest">
              <MenuSeparator />
              <MenuLabel :text="t('Позвать друга')" />
              <RoomInviteFriendList
                :friends="social.friends()"
                :room-id="roomClientState.roomId"
                :present-user-ids="roomAccountIds"
                @close="close"
                @toast="showToast"
              />
            </template>
          </template>
        </DropdownMenu>
        <ControlGroup
          class="room-panel-switches room-panel-switches--topbar"
          :label="t('Открыть раздел панели комнаты')"
        >
          <IconButton
            class="room-panel-switches__button"
            :label="t('Чат')"
            tooltip-side="bottom"
            :aria-pressed="chatActive"
            :dot="roomUnreadCount > 0"
            :size="32"
            @click="panelToggle.toggleRoomPanel('chat')"
          >
            <MessageSquare aria-hidden="true" />
          </IconButton>
          <IconButton
            v-if="roomClientState.roomIsStatic"
            class="room-panel-switches__button"
            :label="t('Участники')"
            tooltip-side="bottom"
            :aria-pressed="participantsActive"
            :size="32"
            @click="panelToggle.toggleRoomPanel('participants')"
          >
            <Users aria-hidden="true" />
          </IconButton>
        </ControlGroup>
      </div>
    </div>

    <div
      v-if="!voiceFailed"
      :class="['room-topbar__status', `room-topbar__status--${connection.stateName}`]"
      :title="connection.title || undefined"
      :hidden="connection.stateName === 'idle' || page.screen !== 'room'"
    >
      <span class="room-topbar__status-dot" aria-hidden="true"></span>
      <span>{{ connection.label }}</span>
    </div>
    <RoomVoiceFailure v-if="voiceFailed && !mobileCall.isMobileCallActive()" class="room-topbar__voice-failure" />
  </Topbar>
</template>
