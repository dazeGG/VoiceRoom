<script setup lang="ts">
import { isDeletedAccountLogin } from '@voiceroom/shared/account-security';
import { isOfficialAccount } from '@voiceroom/shared/official-account';
import { badgeOf } from '@/shared/badges';
import { t } from '@/shared/i18n';
import { ChevronLeft, Phone, User, WifiOff } from '@lucide/vue';
import { computed, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import type { AuthUser } from '@/api/auth';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import AttachmentDropOverlay from '@/shared/chat/AttachmentDropOverlay.vue';
import { getAttachmentComposeStore } from '@/shared/chat/attachment-compose-stores';
import { AttachmentDrop } from '@/shared/chat/attachment-drop';
import EmojiText from '@/shared/chat/EmojiText.vue';
import {
  DEFAULT_FREQUENT_REACTIONS,
  loadFrequentReactions,
  phoneQuickReactions
} from '@/shared/chat/frequent-reactions';
import { effectivePresenceStatus, presenceStatusLabel } from '@/shared/presence';
import {
  AccountBadge,
  Avatar,
  Button,
  Dialog,
  Garland,
  IconButton,
  Pressable,
  Splitter,
  OverlayPresence
} from '@voiceroom/ui-kit/components';
import { useCallEntry } from '@/features/friend-call/use-call-entry';
import CallEntryIcon from '@/features/friend-call/CallEntryIcon.vue';
import FriendCallStage from '@/features/friend-call/FriendCallStage.vue';
import { callPeer, useFriendCallStore } from '@/features/friend-call/friend-call.store';
import { useFriendCallStatus } from '@/features/friend-call/use-friend-call-status';
import { displayNameOf } from '@/shared/utils/display-name';
import { useLobby } from '../../model/lobby-context';
import { useToastsStore } from '../../model/toasts.store';
import { useDmCallHeight } from '../../model/use-dm-call-height';
import { useOffline } from '../../model/use-offline';
import DmConversation from './dm/DmConversation.vue';
import DmProfilePanel from './dm/DmProfilePanel.vue';

const lobby = useLobby();
const appearance = useAppearanceStore();
const { pushToast } = useToastsStore();

const { self, portrait, sideways } = defineProps<{
  self: AuthUser;
  /** A phone's chat, however the phone is held. */
  portrait?: boolean;
  /** That phone is on its side: a call stays above the chat instead of covering it. */
  sideways?: boolean;
}>();
const emit = defineEmits<{
  back: [];
  /** A phone profile asked to search this chat. */
  search: [peerId: string];
}>();
const mobileChat = defineModel<boolean>('mobileChat', { default: false });

const quickReactions = ref<string[]>([...DEFAULT_FREQUENT_REACTIONS]);

const peerId = computed(() => lobby.selectedFriendId ?? '');
const calls = useFriendCallStore();
const activeCall = computed(() => {
  if (!calls.enabled || !calls.voice) return undefined;
  const record = calls.record(calls.voice.callId);
  if (record && record.call.phase !== 'closed' && callPeer(record.call, calls.userId).id === peerId.value)
    return record;
  return undefined;
});
const declinedCall = shallowRef<typeof activeCall.value>();
watch(activeCall, (current, previous, onCleanup) => {
  declinedCall.value = undefined;
  if (current || !previous) return;
  const closed = calls.record(previous.call.id);
  if (closed?.call.endReason !== 'declined' || closed.call.endedByUserId === calls.userId) return;
  declinedCall.value = closed;
  const timeout = setTimeout(() => (declinedCall.value = undefined), 800);
  onCleanup(() => clearTimeout(timeout));
});
const stageCall = computed(() => {
  const declined = declinedCall.value;
  if (declined && callPeer(declined.call, calls.userId).id === peerId.value) return declined;
  return activeCall.value;
});
const status = useFriendCallStatus(() => stageCall.value);
const peer = computed(() => {
  const threadPeer = lobby.thread.peer;
  if (threadPeer?.id === peerId.value) return threadPeer;
  return null;
});
const headerPeer = computed(() => peer.value ?? (stageCall.value && callPeer(stageCall.value.call, calls.userId)));
const peerName = computed(() => (peer.value ? displayNameOf(peer.value) : (headerPeer.value?.displayName ?? '')));
const online = computed(() => lobby.friends.find((entry) => entry.user.id === peerId.value)?.online ?? false);
const canCompose = computed(() => lobby.thread.contact?.canMessage !== false && !lobby.thread.historyError);
const canCall = computed(
  () => lobby.thread.contact?.canCall ?? Boolean(lobby.friends.find((entry) => entry.user.id === peerId.value))
);
const stranger = computed(() => lobby.thread.contact?.isFriend === false);
// A deleted account's login is a placeholder, and it has no profile to open.
const deleted = computed(() => Boolean(peer.value && isDeletedAccountLogin(peer.value.login)));
const strangerLabel = computed(() => {
  if (!peer.value) return '';
  const login = peer.value.login;
  const relationship = lobby.getFriendRelationship(peer.value.id);
  if (relationship === 'outgoing') return t('@{login} · заявка отправлена', { login });
  if (relationship === 'incoming') return t('@{login} · хочет добавить вас в друзья', { login });
  return t('@{login} · не в друзьях', { login });
});
// The official VoiceRoom account has no profile, friendship, block or calls.
const official = computed(() => isOfficialAccount({ id: peerId.value }));
const call = useCallEntry(
  () => headerPeer.value?.id,
  () => online.value
);
const presence = computed(() =>
  effectivePresenceStatus(online.value, peer.value?.presenceStatus, peer.value?.doNotDisturb)
);
const expandedCallId = ref('');
const expanded = computed(() => expandedCallId.value === stageCall.value?.call.id);
// The phone's full-screen call is drawn for a phone held upright.
const uprightCall = computed(() => Boolean(portrait && !sideways));
const mobileStage = computed(() => Boolean(uprightCall.value && stageCall.value && !mobileChat.value));
const chatVisible = computed(() => !mobileStage.value && (uprightCall.value || !expanded.value));
const dmView = useTemplateRef<HTMLElement>('dmView');
const narrowThread = ref(false);
const compactProfile = computed(() => portrait || narrowThread.value);
const compactProfilePeer = ref('');
const profileVisible = computed(
  () => lobby.thread.profileOpen && (!compactProfile.value || compactProfilePeer.value === peerId.value)
);
const profile = computed(() => {
  if (!chatVisible.value || !profileVisible.value || !peer.value || official.value || deleted.value) return null;
  return { peer: peer.value, online: online.value, isFriend: lobby.thread.contact?.isFriend ?? false };
});

watch(
  dmView,
  (element, _, onCleanup) => {
    if (!element) return;
    const measure = () => {
      // Leave at least 320px for the conversation beside the 328px profile.
      narrowThread.value = element.clientWidth > 0 && element.clientWidth < 648;
    };
    measure();
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      onCleanup(() => observer.disconnect());
    } else {
      window.addEventListener('resize', measure);
      onCleanup(() => window.removeEventListener('resize', measure));
    }
  },
  { flush: 'post' }
);

function toggleProfile(): void {
  if (profileVisible.value) {
    closeProfile();
    return;
  }
  compactProfilePeer.value = peerId.value;
  if (!lobby.thread.profileOpen) lobby.toggleProfile();
}

function closeProfile(): void {
  compactProfilePeer.value = '';
  lobby.closeProfile();
}

const singlePane = computed(() => {
  if (!chatVisible.value) return 'side';
  if (uprightCall.value || !stageCall.value) return 'main';
  return undefined;
});
const { min, max, size, commit } = useDmCallHeight(useTemplateRef<HTMLElement>('panes'));

function back(): void {
  if (!sideways && activeCall.value && mobileChat.value) {
    mobileChat.value = false;
  } else {
    emit('back');
  }
}

const offline = useOffline();
const typing = computed(() => Boolean(portrait && peer.value && lobby.dmTyping.activityOf(peer.value.id)));
const inCall = computed(() => status.value?.subtitle || (call.value.visible && call.value.peerInCall));
const statusText = computed(() => {
  if (typing.value) return t('печатает…');
  if (status.value?.subtitle) return status.value.subtitle;
  if (official.value) return t('Отвечает разработчик');
  if (call.value.visible && call.value.peerInCall) return t('в звонке');
  if (portrait && offline.value) return t('ждём сеть…');
  if (stranger.value && peer.value) return strangerLabel.value;
  return presenceStatusLabel(presence.value).toLowerCase();
});
const statusTone = computed(() => {
  if (typing.value) return 'typing';
  if (inCall.value) return 'in-call';
  return portrait && offline.value ? 'offline' : presence.value;
});
// A phone opens the profile from the name itself.
const headProfile = computed(() => Boolean(portrait && !official.value && !deleted.value));

function searchChat(): void {
  closeProfile();
  emit('search', peerId.value);
}

function openFoundMessage(messageId: string): void {
  const id = peerId.value;
  closeProfile();
  void lobby.openDmAt(id, messageId);
}

function returnToCall(): void {
  mobileChat.value = false;
}

function openCall(): void {
  if (uprightCall.value && activeCall.value) mobileChat.value = false;
  else void call.value.open();
}

// One compose store per conversation, kept across switches so a half-written
// message's attachments are still there on return.
const media = computed(() => (peerId.value ? getAttachmentComposeStore('dm', peerId.value, self.id) : null));

onMounted(() => {
  void loadFrequentReactions('chat', self.id).then((emoji) => {
    if (emoji.length > 0) quickReactions.value = emoji;
  });
});

const drop = new AttachmentDrop({
  media: () => media.value,
  onError: (message) => pushToast(message, { variant: 'error' })
});
</script>

<template>
  <div
    ref="dmView"
    class="dm-view"
    :class="{ 'dm-view--portrait': portrait }"
    role="region"
    :aria-label="t('Личные сообщения')"
    @dragenter="chatVisible && canCompose && drop.enter($event)"
    @dragover="chatVisible && canCompose && drop.over($event)"
    @dragleave="drop.leave"
    @drop="chatVisible && canCompose && drop.drop($event)"
  >
    <AttachmentDropOverlay v-if="chatVisible && canCompose && drop.active" />
    <div class="dm-view__col" data-vr-part="chat">
      <div
        v-if="headerPeer"
        v-show="!mobileStage"
        class="dm-view__header"
        data-vr-part="chat-header"
        :class="{ 'dm-view__header--festive': appearance.festiveDecor }"
      >
        <IconButton v-if="portrait" :label="t('Назад')" :size="44" @click="back">
          <ChevronLeft aria-hidden="true" />
        </IconButton>
        <component
          :is="headProfile ? Pressable : 'div'"
          class="dm-view__head"
          v-bind="
            headProfile
              ? {
                  display: 'flex',
                  'aria-label': t('Профиль'),
                  'aria-pressed': profileVisible,
                  'aria-haspopup': 'dialog',
                  disabled: !peer
                }
              : {}
          "
          @click="headProfile && toggleProfile()"
        >
          <Avatar
            :name="peerName"
            :src="headerPeer.avatarUrl"
            :color-key="headerPeer.avatarColorKey"
            :background="headerPeer.avatarAccent || undefined"
            :brand="official"
            :hat="peer?.hat"
            :size="40"
            :online="presence === 'online'"
            :afk="presence === 'away'"
            :dnd="presence === 'dnd'"
            :show-dot="!official"
            ring="var(--vr-bg)"
          />
          <span class="dm-view__head-text">
            <span class="dm-view__head-name">
              <EmojiText :text="peerName" /><AccountBadge :badge="official ? 'official' : badgeOf(headerPeer.id)" />
            </span>
            <span
              v-if="!deleted"
              :class="['dm-view__head-status', `dm-view__head-status--${statusTone}`]"
              :role="status?.timed ? 'timer' : undefined"
            >
              {{ statusText }}
            </span>
          </span>
        </component>
        <IconButton
          v-if="!official && call.visible && (canCall || call.mode !== 'start')"
          :label="call.label"
          :tooltip-description="call.description"
          :variant="call.accent ? 'soft' : 'default'"
          :size="portrait ? 44 : 40"
          :disabled="call.disabled"
          @click="openCall"
        >
          <CallEntryIcon :mode="call.mode" />
        </IconButton>
        <IconButton
          v-if="!portrait && !official && !deleted"
          :label="t('Профиль')"
          :aria-pressed="profileVisible"
          :aria-haspopup="compactProfile ? 'dialog' : undefined"
          :size="40"
          :disabled="!peer"
          @click="toggleProfile"
        >
          <User aria-hidden="true" />
        </IconButton>
      </div>

      <!-- The chat could not be loaded: a phone still needs its way out. -->
      <div v-else-if="portrait" class="dm-view__header">
        <IconButton :label="t('Назад')" :size="44" @click="back">
          <ChevronLeft aria-hidden="true" />
        </IconButton>
      </div>

      <Garland v-if="headerPeer && appearance.festiveDecor && !mobileStage" :seed="11" />
      <div v-if="portrait && offline && !mobileStage" class="dm-view__offline" role="status">
        <WifiOff aria-hidden="true" />
        <span>{{ t('Нет сети, отправим позже') }}</span>
      </div>
      <Button
        v-if="uprightCall && activeCall && !mobileStage"
        variant="soft"
        layout="start"
        fill
        class="dm-view__call-bar"
        @click="returnToCall"
      >
        <template #icon><Phone aria-hidden="true" /></template>
        {{ t('Вернуться к звонку') }}
      </Button>
      <div ref="panes" class="dm-view__panes">
        <Splitter
          direction="vertical"
          :single-pane="singlePane"
          :label="t('Высота звонка')"
          :size="size"
          :min-size="min"
          :max-size="max"
          @commit="commit($event.size)"
        >
          <template #side>
            <FriendCallStage
              v-if="stageCall && status"
              :key="stageCall.call.id"
              :call="stageCall.call"
              :status="status"
              :portrait="uprightCall"
              :expanded="expanded"
              @back="emit('back')"
              @messages="mobileChat = true"
              @toggle-expanded="expandedCallId = expanded ? '' : stageCall.call.id"
            />
          </template>
          <DmConversation
            v-if="peerId"
            :key="peerId"
            :peer-id="peerId"
            :self="self"
            :peer="peer"
            :presence="presence"
            :media="media"
            :quick-reactions="portrait ? phoneQuickReactions(quickReactions) : quickReactions"
            :visible="chatVisible"
            :portrait="Boolean(portrait)"
          />
        </Splitter>
      </div>
    </div>

    <OverlayPresence :show="Boolean(profile && compactProfile)">
      <Dialog
        v-if="profile && compactProfile"
        open
        :layout="portrait ? 'sheet' : 'panel'"
        trim="bare"
        :closable="false"
        :title="t('Профиль {name}', { name: peerName })"
        :on-close="closeProfile"
        initial-focus=".dm-profile__close"
      >
        <DmProfilePanel
          :key="profile.peer.id"
          v-bind="profile"
          class="dm-profile--in-dialog"
          :sheet="Boolean(portrait)"
          @search="searchChat"
          @open-message="openFoundMessage"
          @close="closeProfile"
          @toast="pushToast()"
        />
      </Dialog>
    </OverlayPresence>
    <DmProfilePanel
      v-if="profile && !compactProfile"
      :key="profile.peer.id"
      v-bind="profile"
      :sheet="false"
      @close="closeProfile"
      @toast="pushToast()"
    />
  </div>
</template>
