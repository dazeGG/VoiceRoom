<script setup lang="ts">
import { Separator, Button, TabsPanel, OverlayPresence } from '@voiceroom/ui-kit/components';
// The one room chat. The in-room rail and the lobby preview differ only in how
// the viewer is identified and in who owns the surrounding panel chrome, so
// both render this component instead of keeping parallel implementations.
import { t } from '@/shared/i18n';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { ChatMessage } from '@/api/rooms';
import { useProfileCardUiStore } from '@/entities/profile-card/profile-card-ui.store';
import { useRoomMembershipStore } from '@/entities/room/room-membership.store';
import { useSessionStore } from '@/features/auth/session.store';
import { getDesktopBoundaryPolicy } from '@/platform/desktop-boundary';
import { keepGroups } from '@/shared/chat/keep-groups';
import AttachmentDropOverlay from '@/shared/chat/AttachmentDropOverlay.vue';
import { downloadAttachment } from '@/shared/chat/attachment-actions';
import type { AttachmentComposeStore } from '@/shared/chat/attachment-compose';
import { getAttachmentComposeStore } from '@/shared/chat/attachment-compose-stores';
import { AttachmentDrop } from '@/shared/chat/attachment-drop';
import { useGradualRows } from '@/shared/chat/use-gradual-rows';
import { copyMessageImage, copyMessageText } from '@/shared/chat/use-chat-scroll';
import {
  DEFAULT_FREQUENT_REACTIONS,
  loadFrequentReactions,
  phoneQuickReactions
} from '@/shared/chat/frequent-reactions';
import { MessageMenuState } from '@/shared/chat/message-menu-state';
import MessageBubble from '@/shared/chat/MessageBubble.vue';
import MessageContextMenu from '@/shared/chat/MessageContextMenu.vue';
import ReactionSheet from '@/shared/chat/ReactionSheet.vue';
import StructuredMessageContent from '@/shared/chat/StructuredMessageContent.vue';
import OutgoingMessages from '@/shared/chat/OutgoingMessages.vue';
import ReportMessageDialog from '@/shared/chat/ReportMessageDialog.vue';
import { useChatDraft } from '@/shared/chat/use-chat-draft';
import { applyRoomDeleted, applyRoomNotFound, applyRoomUpdated } from '@voiceroom/call/engine/room/lifecycle';
import { getParticipantById } from '@voiceroom/call/engine/room/participants';
import { state as roomState } from '@voiceroom/call/engine/core/room-runtime.store';
import { mentionProfilePerson, participantProfilePerson, roomMessageProfilePerson } from '../profile-card-adapter';
import { buildChatDays, continuesOwnRun, type ChatDay, type ChatGroup } from '../room-chat-view';
import type { OutgoingContext, ShownMessage } from '@/shared/chat/outbox';
import OutgoingBubble from '@/shared/chat/OutgoingBubble.vue';
import RoomRunFrame from './RoomRunFrame.vue';
import { formatChatDayLabel, isSameDay } from '@/shared/utils/chat-date';
import { isReservedPeerId } from '@voiceroom/shared/validation';
import { MAX_ROOM_MESSAGE_LENGTH } from '@voiceroom/shared/room-message-content';
import { usePortraitCallLayout } from '../mobile-call-layout';
import { useRoomSocial } from '../social';
import { useRoomPinsStore } from '../pins.store';
import { useRoomChatSession, type OutgoingRoomMessage } from '../use-room-chat-session';
import PinnedMessagesBar from './PinnedMessagesBar.vue';
import RoomChatComposer from './RoomChatComposer.vue';
import RoomChatMessageGroup from './RoomChatMessageGroup.vue';
import RoomPanelHeader from './RoomPanelHeader.vue';

const props = withDefaults(
  defineProps<{
    roomId: string;
    peerId?: string;
    sessionToken?: string;
    resolveDisplayName: () => string;
    rootClass?: string;
    ariaLabel?: string;
    hidden?: boolean;
    activeTab?: 'chat' | 'participants';
    showParticipants?: boolean;
    visible?: boolean;
    focusComposerOnOpen?: boolean;
    unread?: number;
    participantCount?: number;
    chatTabId?: string | undefined;
    participantsTabId?: string | undefined;
    chatPanelId?: string | undefined;
    participantsPanelId?: string | undefined;
    /** Given, a right click on an author opens the host's participant menu; without it nothing does. */
    onAuthorContextMenu?: ((peerId: string, event: MouseEvent) => void) | undefined;
    /** The room owner may delete anyone's message, not only their own. */
    canModerate?: boolean;
    /**
     * Open the history around this message and scroll to it. Passed explicitly
     * by hosts that route there themselves; the `around` query parameter is
     * still honoured for links that land on the room page directly.
     */
    aroundMessageId?: string | undefined;
  }>(),
  {
    peerId: '',
    sessionToken: '',
    rootClass: 'room-chat-rail',
    ariaLabel: '',
    hidden: false,
    activeTab: 'chat',
    showParticipants: true,
    visible: true,
    focusComposerOnOpen: false,
    unread: 0,
    participantCount: 0,
    chatTabId: undefined,
    participantsTabId: undefined,
    chatPanelId: undefined,
    participantsPanelId: undefined,
    onAuthorContextMenu: undefined,
    canModerate: false,
    aroundMessageId: undefined
  }
);

const emit = defineEmits<{
  selectChat: [];
  selectParticipants: [];
  collapse: [];
  read: [];
  unreadMessage: [];
  toast: [message: string, options?: { variant?: 'error' }];
}>();

defineSlots<{ participants?(): unknown }>();

const social = useRoomSocial();
const phone = usePortraitCallLayout();
const sessionStore = useSessionStore();
const roomPins = useRoomPinsStore();
const membership = useRoomMembershipStore();
const { openProfileCardFor } = useProfileCardUiStore();

const chatVisible = computed(() => props.visible && props.activeTab === 'chat');

function toast(message: string, options?: { variant?: 'error' }): void {
  emit('toast', message, options);
}

const aroundMessageId = (): string | undefined =>
  props.aroundMessageId || new URL(window.location.href).searchParams.get('around') || undefined;
const chat = useRoomChatSession({
  roomId: () => props.roomId,
  peerId: () => props.peerId,
  sessionToken: () => props.sessionToken,
  displayName: () => props.resolveDisplayName(),
  visible: () => chatVisible.value,
  aroundMessageId,
  onRead: () => emit('read'),
  onUnreadMessage: () => emit('unreadMessage'),
  toast,
  lifecycle: { updated: applyRoomUpdated, notFound: applyRoomNotFound, deleted: applyRoomDeleted }
});
const { timeline, scroll, reactions, outbox, isOwnMessage, typingLabel } = chat;

// On a phone the panel is the whole screen rather than a rail beside the
// stage, so it closes with a cross instead of collapsing to the right.
const mobile = ref(false);
const media = computed<AttachmentComposeStore | null>(() =>
  props.roomId ? getAttachmentComposeStore('room', props.roomId, sessionStore.user?.id) : null
);
const quickReactions = ref<string[]>([...DEFAULT_FREQUENT_REACTIONS]);
const draft = useChatDraft({ type: 'room', id: props.roomId });
watch(
  () => sessionStore.user?.id ?? '',
  (userId) => draft.restore(userId),
  { immediate: true }
);

watch(
  () => media.value?.drafts.length ?? 0,
  (count) => scroll.followComposer(count),
  { immediate: true }
);

const attachmentDrop = new AttachmentDrop({
  media: () => media.value,
  onError: (message) => toast(message, { variant: 'error' })
});

const rows = useGradualRows({
  rows: () => timeline.messages,
  whole: () => Boolean(aroundMessageId()),
  scroll
});
const days = computed<ChatDay[]>((previous) => keepGroups(previous, buildChatDays(rows.value, isOwnMessage)));
const saveEdit = (messageId: string, text: string): Promise<void> => chat.saveEdit(messageId, text);

// Starting an edit clears the last send or edit error under the thread.
const menu = new MessageMenuState<ChatMessage>({
  reactions,
  messages: () => timeline.messages,
  onEdit: () => {
    timeline.error = '';
  }
});
onBeforeUnmount(() => menu.dispose());

const composer = ref<{ focus(): void } | null>(null);
watch(composer, (handle) => (menu.composer = handle), { immediate: true });
watch(
  [() => props.focusComposerOnOpen && chatVisible.value && !props.hidden, composer],
  ([shouldFocus, handle]) => {
    if (shouldFocus) handle?.focus();
  },
  { flush: 'post' }
);

// The scrolling body and each day section tell the scroll helper when their
// height changes, so a reader at the newest message stays on it.
const bodyPanel = ref<{ panel: HTMLElement | null } | null>(null);
const bodyElement = computed(() => bodyPanel.value?.panel ?? null);
const daySections = ref<HTMLElement[]>([]);
const sectionWatchers = new Map<HTMLElement, () => void>();

watch(
  bodyElement,
  (element, _previous, onCleanup) => {
    if (element) onCleanup(scroll.body(element));
  },
  { flush: 'post' }
);

watch(
  [bodyElement, days],
  () => {
    const present = new Set(bodyElement.value ? daySections.value : []);
    for (const [section, stop] of sectionWatchers) {
      if (present.has(section)) continue;
      stop();
      sectionWatchers.delete(section);
    }
    for (const section of present) {
      if (!sectionWatchers.has(section)) sectionWatchers.set(section, scroll.keepsNewestInView(section));
    }
  },
  { flush: 'post', immediate: true }
);

onBeforeUnmount(() => {
  for (const stop of sectionWatchers.values()) stop();
  sectionWatchers.clear();
});

// Showing the chat marks it read and parks the view on the newest message. It
// waits for the body element: parking scrolls that element.
watch(
  [chatVisible, () => props.roomId, bodyElement],
  ([isVisible, roomId, body], _previous, onCleanup) => {
    if (!isVisible || !roomId || !body) return;
    onCleanup(chat.show());
  },
  { immediate: true, flush: 'post' }
);

let stopChat = (): void => {};

onMounted(() => {
  mobile.value = !getDesktopBoundaryPolicy().desktopAllowed;
  stopChat = chat.start();

  const userId = sessionStore.user?.id;
  if (props.roomId && userId) {
    void loadFrequentReactions('chat', userId).then((emoji) => {
      if (emoji.length > 0) quickReactions.value = emoji;
    });
  }
});

onBeforeUnmount(() => stopChat());

// Left click on another author (avatar or name) shows their profile card.
// Realtime participant data enriches it when available; message identity is
// the stable fallback after that person has left the room.
// Own rows open your own card; the host renders it in self mode, without
// friend actions.
const canOpenProfile = (group: ChatGroup): boolean => !group.self || Boolean(sessionStore.user?.id);

function openUserProfile(group: ChatGroup, event: MouseEvent): void {
  if (!canOpenProfile(group)) return;
  event.preventDefault();
  event.stopPropagation();
  const anchor = event.currentTarget;
  const person = profilePerson(group);
  queueMicrotask(() => openProfileCardFor(person, anchor));
}

function profilePerson(group: ChatGroup) {
  const participant = getParticipantById(group.peerId);
  return participant
    ? participantProfilePerson(social, participant)
    : roomMessageProfilePerson(social, group.messages[0]);
}

// A mention opens the same card the author's avatar opens, so "who is this"
// has one answer everywhere in the message.
function openMentionProfile(userId: string, label: string, event: MouseEvent): void {
  if (!userId) return;
  event.preventDefault();
  event.stopPropagation();
  const anchor = event.currentTarget;
  const person = mentionProfilePerson(social, userId, label, membership.getRoomMembership(props.roomId).members, [
    ...roomState.peers.values()
  ]);
  queueMicrotask(() => openProfileCardFor(person, anchor));
}

function openUserMenu(group: ChatGroup, event: MouseEvent): void {
  if (group.self || !props.onAuthorContextMenu) return;
  event.preventDefault();
  event.stopPropagation();
  props.onAuthorContextMenu(group.peerId, event);
}

/** The message the full emoji picker was opened for, on a phone. */
const pickingFor = ref('');
function openPicker(messageId: string): void {
  if (phone.value) pickingFor.value = messageId;
  else scroll.openReactionPicker(messageId);
}
function pickReaction(emoji: string): void {
  const messageId = pickingFor.value;
  pickingFor.value = '';
  void reactions.toggle(messageId, emoji);
}

// Messages on their way stand where their copies will: under the own run they
// go on with, or with the day line and the header of the run they start.
const outgoingContinues = computed(() => {
  const next = outbox.items[0];
  const last = timeline.messages.at(-1);
  if (!next || !last || !isOwnMessage(last)) return false;
  // The server files a message under the live peer that proves itself, else under the account's own id.
  const sameWriter = props.sessionToken ? last.peerId === props.peerId : isReservedPeerId(last.peerId);
  return sameWriter && continuesOwnRun(last, next.createdAt);
});
/** The label of the day a message on its way opens; '' on a day the chat already has. */
const outgoingDay = computed(() => {
  const next = outbox.items[0];
  const last = timeline.messages.at(-1);
  if (!next || (last && isSameDay(last.createdAt, next.createdAt))) return '';
  return formatChatDayLabel(next.createdAt);
});
/** The header of a run a message on its way starts, as the server will describe its author. */
const outgoingGroup = computed<ChatGroup | undefined>(() => {
  const next = outbox.items[0];
  if (!next) return undefined;
  const user = sessionStore.user;
  const source: ChatMessage = timeline.messages.findLast(isOwnMessage) ?? {
    id: next.localId,
    authorUserId: user?.id ?? null,
    avatarAccent: user?.avatarAccent ?? null,
    avatarColorKey: user?.avatarColorKey ?? '',
    avatarUrl: user?.avatarUrl ?? null,
    createdAt: next.createdAt,
    editedAt: null,
    expiresAt: Number.MAX_SAFE_INTEGER,
    name: props.resolveDisplayName(),
    peerId: props.peerId,
    roomId: props.roomId,
    text: ''
  };
  return buildChatDays([{ ...source, createdAt: next.createdAt }], () => true)[0]?.groups[0];
});
const ownShown = computed<ShownMessage[]>(() =>
  outbox.items.length
    ? timeline.messages.filter(isOwnMessage).map(({ id, createdAt, text, replyTo, attachments }) => ({
        id,
        createdAt,
        text,
        replyTo: replyTo?.messageId,
        attachments
      }))
    : []
);

// The context menu acts on the message it was opened on.
const menuMessage = computed(() => menu.opened?.message ?? null);
const menuImage = computed(() => menu.opened?.image ?? null);

function onMenuMessage(action: (message: ChatMessage) => void): () => void {
  return () => {
    const message = menuMessage.value;
    if (message) action(message);
  };
}

function onMenuImage(action: (image: NonNullable<typeof menuImage.value>) => void): (() => void) | undefined {
  if (!menuImage.value) return undefined;
  return () => {
    const image = menuImage.value;
    if (image) action(image);
  };
}

const canReport = computed(() =>
  Boolean(sessionStore.user?.id && menuMessage.value && !isOwnMessage(menuMessage.value))
);
</script>

<template>
  <aside
    class="room-chat-panel"
    data-vr-part="chat"
    :class="rootClass"
    :aria-label="ariaLabel || t('Панель комнаты')"
    :hidden="hidden"
    @dragenter="attachmentDrop.enter"
    @dragover="attachmentDrop.over"
    @dragleave="attachmentDrop.leave"
    @drop="attachmentDrop.drop"
  >
    <AttachmentDropOverlay v-if="chatVisible && attachmentDrop.active" />
    <RoomPanelHeader
      :active-tab="activeTab"
      :show-participants="showParticipants"
      :unread="unread"
      :participant-count="participantCount"
      :mobile="mobile"
      :chat-tab-id="chatTabId"
      :participants-tab-id="participantsTabId"
      :chat-panel-id="chatPanelId"
      :participants-panel-id="participantsPanelId"
      @select-chat="emit('selectChat')"
      @select-participants="emit('selectParticipants')"
      @collapse="emit('collapse')"
    />

    <template v-if="activeTab === 'chat'">
      <PinnedMessagesBar
        :can-unpin="Boolean(sessionStore.user?.id)"
        @jump="chat.jumpTo"
        @unpin="(messageId: string) => void chat.togglePinned(messageId)"
      />
      <TabsPanel
        :id="chatPanelId"
        ref="bodyPanel"
        class="room-chat-panel__body"
        :class="{ 'room-chat-panel__body--phone': phone }"
        :role="showParticipants ? 'tabpanel' : 'region'"
        :aria-labelledby="chatTabId"
        @scroll="scroll.onScroll(chat.loadOlder)"
      >
        <p v-if="timeline.loading" class="room-chat-panel__note">{{ t('Загружаем сообщения…') }}</p>
        <template v-else-if="days.length">
          <Button
            v-if="timeline.paged && (timeline.loadingOlder || timeline.hasMoreBefore)"
            variant="plain"
            size="sm"
            class="room-chat-panel__note"
            :disabled="timeline.loadingOlder"
            @click="chat.loadOlder(scroll.element)"
          >
            {{ timeline.loadingOlder ? t('Загружаем…') : t('Показать предыдущие') }}
          </Button>
          <section
            v-for="day in days"
            :key="day.key"
            ref="daySections"
            class="room-chat-panel__day"
            :aria-label="day.label"
          >
            <Separator class="room-chat-panel__day-divider" data-vr-part="chat-day" :aria-label="day.label">
              <span class="room-chat-panel__day-label">{{ day.label }}</span>
            </Separator>
            <RoomChatMessageGroup
              v-for="group in day.groups"
              :key="group.key"
              :group="group"
              :can-open-profile="canOpenProfile(group)"
              :menu="menu"
              :reactions="reactions"
              :on-save-edit="saveEdit"
              :on-mention="openMentionProfile"
              :phone="phone"
              @menu="(message: ChatMessage, event: MouseEvent) => menu.open(message, event)"
              @heart="(messageId: string) => void reactions.toggle(messageId, '❤️')"
              @open-profile="(event: MouseEvent) => openUserProfile(group, event)"
              @author-menu="(event: MouseEvent) => openUserMenu(group, event)"
              @jump="chat.jumpTo"
              @copy="(message: ChatMessage) => void copyMessageText(message.text, toast)"
            />
          </section>
        </template>
        <p v-else-if="!outbox.items.length" class="room-chat-panel__note">
          {{ t('Пока пусто. Напишите первое сообщение.') }}
        </p>
        <OutgoingMessages
          :class="{
            'room-chat-panel__outgoing--run': days.length && !outgoingContinues && !outgoingDay
          }"
          :items="outbox.items"
          :messages="ownShown"
          :continues="outgoingContinues"
          :phone="phone"
          @retry="(localId: string) => outbox.retry(localId)"
          @discard="(localId: string) => outbox.discard(localId)"
        >
          <template #run="{ row }">
            <Separator
              v-if="outgoingDay"
              class="room-chat-panel__day-divider"
              data-vr-part="chat-day"
              :aria-label="outgoingDay"
            >
              <span class="room-chat-panel__day-label">{{ outgoingDay }}</span>
            </Separator>
            <RoomRunFrame
              v-if="!phone && outgoingGroup"
              :group="outgoingGroup"
              :can-open-profile="canOpenProfile(outgoingGroup)"
              @open-profile="(event: MouseEvent) => outgoingGroup && openUserProfile(outgoingGroup, event)"
            >
              <OutgoingBubble v-bind="row" />
            </RoomRunFrame>
            <OutgoingBubble v-else v-bind="row" />
          </template>
        </OutgoingMessages>
      </TabsPanel>

      <p v-if="timeline.error" class="room-chat-panel__error">{{ timeline.error }}</p>

      <RoomChatComposer
        ref="composer"
        v-model:reply-target="menu.replyTarget"
        :room-id="roomId"
        :draft="draft"
        :media="media"
        :typing-label="typingLabel"
        :on-edit-last="() => menu.editLast(chat.lastOwnMessage())"
        @send="(message: OutgoingRoomMessage, context: OutgoingContext) => chat.send(message, context)"
        @jump="chat.jumpTo"
        @toast="toast"
      />
    </template>
    <TabsPanel
      v-else-if="$slots.participants"
      :id="participantsPanelId"
      class="room-chat-panel__members"
      :aria-labelledby="participantsTabId"
    >
      <slot name="participants" />
    </TabsPanel>
  </aside>

  <OverlayPresence :show="Boolean(menu.opened)">
    <MessageContextMenu
      v-if="menu.opened"
      open
      :x="menu.opened.x"
      :y="menu.opened.y"
      :quick-reactions="phone ? phoneQuickReactions(quickReactions) : quickReactions"
      :active-reactions="menu.activeReactions"
      :can-react="Boolean(sessionStore.user?.id)"
      :can-pin="Boolean(sessionStore.user?.id)"
      :pinned="roomPins.isMessagePinned(menu.opened.message.id)"
      :can-edit="isOwnMessage(menu.opened.message)"
      :can-delete="isOwnMessage(menu.opened.message) || canModerate"
      :on-copy-image="onMenuImage((image) => void copyMessageImage(image, toast))"
      :on-download-image="onMenuImage((image) => downloadAttachment(image))"
      :on-react="(emoji: string) => onMenuMessage((message) => void reactions.toggle(message.id, emoji))()"
      :sheet="phone"
      :on-open-reaction-picker="() => onMenuMessage((message) => openPicker(message.id))()"
      :on-reply="onMenuMessage((message) => menu.replyTo(message))"
      :on-copy="onMenuMessage((message) => void copyMessageText(message.text, toast))"
      :on-toggle-pin="onMenuMessage((message) => void chat.togglePinned(message.id))"
      :on-edit="onMenuMessage((message) => menu.edit(message.id))"
      :on-delete="onMenuMessage((message) => void chat.deleteMessage(message.id))"
      :on-report="canReport ? onMenuMessage((message) => menu.report(message.id)) : undefined"
      @close="menu.close()"
    >
      <template v-if="phone && menuMessage" #preview>
        <div class="phone-message phone-message--last" :class="{ 'phone-message--own': isOwnMessage(menuMessage) }">
          <MessageBubble
            phone
            :message="menuMessage"
            :text="menuMessage.text"
            :author="{ name: menuMessage.name, own: isOwnMessage(menuMessage) }"
            variant="chat-msg"
            :maxlength="MAX_ROOM_MESSAGE_LENGTH"
            first
            :editing="false"
            :menu-open="false"
            :reactions="reactions"
            :user-id="undefined"
            :on-save-edit="(text: string) => chat.saveEdit(menuMessage?.id ?? '', text)"
          >
            <template #content="{ shown }">
              <div v-if="!shown.codeOnly" class="room-chat-group__content">
                <StructuredMessageContent :content="shown.content" :fallback="shown.text" />
              </div>
            </template>
          </MessageBubble>
        </div>
      </template>
    </MessageContextMenu>
  </OverlayPresence>

  <OverlayPresence :show="Boolean(pickingFor)">
    <ReactionSheet v-if="pickingFor" :frequent-emoji="quickReactions" @pick="pickReaction" @close="pickingFor = ''" />
  </OverlayPresence>

  <OverlayPresence :show="Boolean(menu.reportedId && roomId)">
    <ReportMessageDialog
      v-if="menu.reportedId && roomId"
      :target="{ kind: 'room_message', roomId, messageId: menu.reportedId }"
      @close="menu.closeReport()"
      @reported="(message: string) => toast(message)"
    />
  </OverlayPresence>
</template>
