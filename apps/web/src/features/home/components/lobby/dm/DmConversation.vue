<script setup lang="ts">
import { isDeletedAccountLogin } from '@voiceroom/shared/account-security';
import { useHatHint } from '@/entities/hats/hat-hint';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import { isOfficialAccount } from '@voiceroom/shared/official-account';
import { badgeOf } from '@/shared/badges';
import {
  EmptyState,
  AccountBadge,
  Avatar,
  Badge,
  Button,
  HatHint,
  IconButton,
  Pressable
} from '@voiceroom/ui-kit/components';
import { ChevronDown } from '@lucide/vue';
import { attachmentVariantUrl } from '@/api/attachments';
// One open thread: its messages and its compose field. The DM view mounts it
// per peer, so opening another thread starts from a clean slate — no editing,
// reply or menu carried over, the thread's own draft and reactions loaded.
import { t } from '@/shared/i18n';
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue';
import type { AuthUser } from '@/api/auth';
import type { DirectMessage } from '@/api/dm';
import type { PublicUser } from '@/api/friends';
import { getAppRealtime } from '@/api/realtime';
import { useProfileCardUiStore } from '@/entities/profile-card/profile-card-ui.store';
import { downloadAttachment } from '@/shared/chat/attachment-actions';
import type { AttachmentComposeStore } from '@/shared/chat/attachment-compose';
import EmojiText from '@/shared/chat/EmojiText.vue';
import MessageBubble from '@/shared/chat/MessageBubble.vue';
import MessageContextMenu from '@/shared/chat/MessageContextMenu.vue';
import MessageState from '@/shared/chat/MessageState.vue';
import { createVoiceThread, VOICE_THREAD } from '@/shared/chat/voice-thread';
import PhoneMessageRow from '@/shared/chat/PhoneMessageRow.vue';
import PhotoViewer, { type PhotoViewerItem } from '@/shared/chat/PhotoViewer.vue';
import ReactionSheet from '@/shared/chat/ReactionSheet.vue';
import { MessageMenuState } from '@/shared/chat/message-menu-state';
import OutgoingMessages from '@/shared/chat/OutgoingMessages.vue';
import { createReactionStore } from '@/shared/chat/reaction-store';
import ReportMessageDialog from '@/shared/chat/ReportMessageDialog.vue';
import { formatTypingLabel } from '@/shared/chat/typing';
import { copyMessageImage, copyMessageText, useChatScroll } from '@/shared/chat/use-chat-scroll';
import StructuredMessageContent from '@/shared/chat/StructuredMessageContent.vue';
import type { ProfileCardPerson } from '@/shared/components/profile-card';
import type { PresenceStatus } from '@/shared/presence';
import { formatChatDayLabel, isSameDay } from '@/shared/utils/chat-date';
import { clockTime } from '@/shared/utils/date-format';
import { displayNameOf } from '@/shared/utils/display-name';
import { useLobby } from '../../../model/lobby-context';
import type { OutgoingDirectMessage } from '../../../model/lobby.store';
import { usePendingDeletesStore } from '../../../model/pending-deletes.store';
import { useThreadPlace } from '../../../model/use-thread-place';
import { useToastsStore } from '../../../model/toasts.store';
import DmComposer from './DmComposer.vue';
import DmCallEvent from './DmCallEvent.vue';
import DmInviteCard from './DmInviteCard.vue';
import DmContactNotice from './DmContactNotice.vue';
import BlockContactDialog from '../BlockContactDialog.vue';

const { peerId, self, peer, presence, media, quickReactions, visible, portrait } = defineProps<{
  peerId: string;
  self: AuthUser;
  peer: PublicUser | null;
  presence: PresenceStatus;
  media: AttachmentComposeStore | null;
  quickReactions: string[];
  visible: boolean;
  /** A portrait phone: bubbles, gestures and a sheet instead of the desktop feed. */
  portrait: boolean;
}>();

interface Group {
  key: string;
  fromMe: boolean;
  bubbles: [DirectMessage, ...DirectMessage[]];
}

// One calendar day of the thread. Its date pill is sticky inside the day's own
// box, so the next day's pill pushes it away instead of piling on top of it.
interface Day {
  key: string;
  label: string;
  groups: Group[];
}

const lobby = useLobby();
const { pushToast } = useToastsStore();
const myHats = useMyHatsStore();
const { hatHint, hatAction } = useHatHint();
const peerHint = computed(() => hatHint(peer?.hat));
const { openProfileCardFor } = useProfileCardUiStore();
// The view is mounted per peer, like the reaction store below.
const outbox = lobby.outboxFor(peerId);
const selfId = computed(() => self.id);
const selfName = computed(() => displayNameOf(self));
const peerName = computed(() => (peer ? displayNameOf(peer) : ''));
const contact = computed(() => (lobby.thread.contact?.peer.id === peerId ? lobby.thread.contact : null));
// The official VoiceRoom account offers no friendship, block or profile card.
const official = computed(() => isOfficialAccount({ id: peerId }));
// A deleted account keeps its messages but has no friendship, block or profile to offer.
const deleted = computed(() => Boolean(contact.value && isDeletedAccountLogin(contact.value.peer.login)));
// The notice itself says a request is on its way, so sending one needs no toast.
const relationship = computed(() => lobby.getFriendRelationship(peerId));
const requestPending = ref(false);
const showBlock = ref(false);

async function addFriend(): Promise<void> {
  if (requestPending.value) return;
  requestPending.value = true;
  try {
    await lobby.addFriendByUserId(peerId);
  } catch (error) {
    pushToast(error instanceof Error ? error.message : t('Не удалось отправить заявку'), { variant: 'error' });
  } finally {
    requestPending.value = false;
  }
}

async function acceptFriend(): Promise<void> {
  if (requestPending.value) return;
  requestPending.value = true;
  try {
    await lobby.acceptRequestByUserId(peerId);
  } catch (error) {
    pushToast(error instanceof Error ? error.message : t('Не удалось принять заявку'), { variant: 'error' });
  } finally {
    requestPending.value = false;
  }
}

async function blockContact(deleteConversation: boolean): Promise<void> {
  showBlock.value = false;
  try {
    await lobby.blockUser(peerId, deleteConversation);
    pushToast(t('{p0} заблокирован', { p0: peerName.value }));
  } catch (error) {
    pushToast(error instanceof Error ? error.message : t('Не удалось заблокировать пользователя'), {
      variant: 'error'
    });
  }
}

const scroll = useChatScroll();
const inviteResponding = ref('');

const reactions = createReactionStore();
reactions.setConversation({ type: 'dm', id: peerId });

const peerTypingActivity = computed(() => (peer ? lobby.dmTyping.activityOf(peer.id) : null));
const typingLabel = computed(() =>
  peer && peerTypingActivity.value
    ? formatTypingLabel([{ name: peerName.value, activity: peerTypingActivity.value }])
    : ''
);

// Split the thread into calendar days, and each day into runs of consecutive
// messages by one sender.
const pendingDeletes = usePendingDeletesStore();
/** The thread as shown: without what was just deleted and can still be brought back. */
const messages = computed(() => lobby.thread.messages.filter((message) => !pendingDeletes.hidden.has(message.id)));
provide(
  VOICE_THREAD,
  createVoiceThread(peerId, () => messages.value)
);

// What was unread when the chat was opened, from the chat list: opening marks
// it read, so it is read off before that. Phones only. A chat opened from a link
// has no list yet; its first page still says what has not been read.
const openedSummary = lobby.conversations.find((entry) => entry.peer.id === peerId);
const listKnown = lobby.conversationsLoaded || Boolean(openedSummary);
const unreadCount = openedSummary?.unreadCount ?? 0;
const newestAtOpen = openedSummary?.lastMessage?.at ?? 0;
const unreadStartId = ref('');

const days = computed<Day[]>(() => {
  const result: Day[] = [];
  let prev: DirectMessage | null = null;
  for (const message of messages.value) {
    const fromMe = message.senderId === selfId.value;
    let day = result.at(-1);
    if (!day || !prev || !isSameDay(prev.createdAt, message.createdAt)) {
      day = { key: message.id, label: formatChatDayLabel(message.createdAt), groups: [] };
      result.push(day);
    }
    const lastGroup = day.groups.at(-1);
    const sameRun = prev && prev.senderId === message.senderId && !prev.call && !message.call;
    if (lastGroup && sameRun && message.id !== unreadStartId.value) {
      lastGroup.bubbles.push(message);
    } else {
      day.groups.push({ key: message.id, fromMe, bubbles: [message] });
    }
    prev = message;
  }
  return result;
});
const hasMessages = computed(() => days.value.length > 0);

// Only the last own message says how far it got on a desktop; while one is on
// its way, that one is the last.
const lastOwnId = computed(() =>
  outbox.items.length
    ? ''
    : (messages.value.findLast((message) => message.senderId === selfId.value && !message.call)?.id ?? '')
);
const stateOf = (message: DirectMessage) => (message.readAt != null ? 'read' : 'sent');

let stopReactions = (): void => {};

onMounted(() => {
  stopReactions = getAppRealtime().subscribe((event) => {
    if (event.type !== 'reaction.updated' || event.payload.conversation.type !== 'dm') return;
    if (event.payload.conversation.id !== peerId) return;
    reactions.applyServer(event.payload.messageId, event.payload.summary);
  });
});

onBeforeUnmount(() => stopReactions());
// Leaving the chat sends what was deleted in it.
onBeforeUnmount(() => pendingDeletes.flush(peerId));

// Keep the composer and scroll state while hiding the chat, and read only while it is on screen.
watch(
  () => visible,
  (isVisible, _, onCleanup) => {
    if (isVisible) onCleanup(lobby.thread.attachReader(peerId));
  },
  { immediate: true, flush: 'post' }
);

// System messages have their own actions.
const menu = new MessageMenuState<DirectMessage>({
  reactions,
  messages: () => messages.value.filter(isOrdinaryMessage)
});
onBeforeUnmount(() => menu.dispose());

const composer = ref<{ focus(): void } | null>(null);
watch(composer, (handle) => (menu.composer = handle), { immediate: true });

// The scrolling body and the thread tell the scroll helper when their height
// changes, so a reader at the newest message stays on it.
const scrollElement = ref<HTMLElement | null>(null);
const threadElement = ref<HTMLElement | null>(null);

watch(
  scrollElement,
  (element, _previous, onCleanup) => {
    if (element) onCleanup(scroll.body(element));
  },
  { flush: 'post' }
);

watch(
  threadElement,
  (element, _previous, onCleanup) => {
    if (element) onCleanup(scroll.keepsNewestInView(element));
  },
  { flush: 'post' }
);

// A new attachment grows the composer; a reader at the bottom stays there.
watch(
  () => media?.drafts.length ?? 0,
  (count) => scroll.followComposer(count),
  { immediate: true }
);

// Prepending older history keeps the same newest id, so it must not trigger
// this latest-message autoscroll and disturb the preserved anchor.
// A message just sent shows at the foot of the thread: the view goes there.
let outgoingCount = 0;
watch(
  () => outbox.items.length,
  (count) => {
    const grew = count > outgoingCount;
    outgoingCount = count;
    if (!grew) return;
    void scroll.settle();
  },
  { immediate: true }
);

const place = useThreadPlace(
  scrollElement,
  () => !scroll.pinned,
  () => portrait
);
let unreadPlaced = false;
/** A thread opened from a link is searched for unread messages once, in its first page. */
let unreadSought = false;

/** Puts the «Новые сообщения» line at the top of the view, once. */
async function placeAtUnread(): Promise<void> {
  await nextTick();
  const line = scrollElement.value?.querySelector<HTMLElement>('.dm-conversation__unread');
  if (unreadPlaced || !line || !scrollElement.value) return;
  unreadPlaced = true;
  scroll.pinned = false;
  line.scrollIntoView?.({ block: 'start' });
  place.onScroll();
}

// The line is set once the thread holds what the chat list said was newest: the
// kept copy shown first may not have it yet.
watch(
  messages,
  (list) => {
    if (!portrait || unreadStartId.value || unreadSought || lobby.thread.anchorMessageId) return;
    if (!listKnown) {
      if (!list.length) return;
      unreadSought = true;
      unreadStartId.value =
        list.find((message) => message.senderId !== selfId.value && message.readAt == null && !message.call)?.id ?? '';
      if (unreadStartId.value) void scroll.settle().then(placeAtUnread);
      return;
    }
    if (!unreadCount) return;
    if (!list.some((message) => message.createdAt >= newestAtOpen)) return;
    const incoming = list.filter((message) => message.senderId !== selfId.value && message.createdAt <= newestAtOpen);
    unreadStartId.value = (incoming.at(-unreadCount) ?? incoming[0])?.id ?? '';
    if (unreadStartId.value) void scroll.settle().then(placeAtUnread);
  },
  { immediate: true }
);

let lastAutoScrolledMessage: string | null = null;
watch(
  () => messages.value.at(-1)?.id ?? '',
  (newestId) => {
    if (newestId === lastAutoScrolledMessage) return;
    const previousId = lastAutoScrolledMessage;
    lastAutoScrolledMessage = newestId;
    // Opened at one message: the view goes to it, not to the end.
    if (lobby.thread.anchorMessageId || lobby.thread.hasMoreAfter) return;
    // A phone reader who scrolled back keeps their place and is told what came.
    const newest = messages.value.at(-1);
    if (portrait && previousId && !scroll.pinned && newest?.senderId !== selfId.value) {
      const from = messages.value.findIndex((message) => message.id === previousId);
      if (from >= 0) place.arrived.value += messages.value.length - 1 - from;
      return;
    }
    void scroll.settle().then(async () => {
      if (portrait) await placeAtUnread();
    });
  },
  { immediate: true }
);

// Opened at one message (a search result, a photo of the profile): once the
// history around it is on screen, bring it to the middle and flash it.
watch(
  () => [lobby.thread.anchorMessageId, lobby.thread.loading, messages.value] as const,
  ([messageId, loading]) => {
    if (!messageId || loading) return;
    scroll.pinned = false;
    void nextTick().then(() => {
      if (lobby.thread.anchorMessageId !== messageId) return;
      lobby.thread.clearAnchor();
      jumpToMessage(messageId);
    });
  },
  { immediate: true, flush: 'post' }
);

function onScroll(): void {
  scroll.onScroll(loadOlder);
  place.onScroll();
}

/** What came while the reader was elsewhere, in the shown window or past its end. */
const arrivedCount = computed(() => place.arrived.value + lobby.thread.arrivedAfter);

async function toNewest(): Promise<void> {
  place.arrived.value = 0;
  place.away.value = false;
  if (lobby.thread.hasMoreAfter) await lobby.thread.showLatest();
  await scroll.settle();
}

const loadOlder = (element: HTMLElement): void => void lobby.loadOlderThread(element);

function jumpToMessage(messageId: string): void {
  scroll.jumpTo(messageId, () => pushToast(t('Сообщение не загружено — прокрутите историю выше')));
}

function profilePerson(fromMe: boolean): ProfileCardPerson | null {
  if (!fromMe && (official.value || deleted.value)) return null;
  return fromMe
    ? {
        userId: selfId.value,
        name: selfName.value,
        login: self.login,
        avatarUrl: self.avatarUrl,
        avatarColorKey: self.avatarColorKey,
        avatarAccent: self.avatarAccent,
        createdAt: self.createdAt,
        hat: myHats.shownHat,
        heartHat: myHats.heartHat,
        presence: 'online'
      }
    : peer && {
        userId: peer.id,
        name: peerName.value,
        login: peer.login,
        avatarUrl: peer.avatarUrl,
        avatarColorKey: peer.avatarColorKey,
        avatarAccent: peer.avatarAccent,
        createdAt: peer.createdAt,
        hat: peer.hat,
        heartHat: peer.heartHat,
        presence
      };
}

function openProfile(event: MouseEvent, fromMe: boolean): void {
  const person = profilePerson(fromMe);
  if (!person) return;
  event.preventDefault();
  event.stopPropagation();
  const anchor = event.currentTarget;
  queueMicrotask(() => openProfileCardFor(person, anchor));
}

function editLastOwnMessage(): boolean {
  return menu.editLast(
    messages.value.findLast((message) => message.senderId === selfId.value && isOrdinaryMessage(message))
  );
}

function isOrdinaryMessage(message: DirectMessage): boolean {
  return !message.invite && !message.call;
}

async function deleteMessage(messageId: string): Promise<void> {
  if (portrait) {
    if (menu.editingId === messageId) menu.stopEditing();
    if (menu.replyTarget?.id === messageId) menu.replyTarget = null;
    pendingDeletes.schedule(peerId, messageId, () => reactions.markDeleted(messageId));
    return;
  }
  try {
    await lobby.deleteMessage(messageId);
    reactions.markDeleted(messageId);
    pushToast(t('Сообщение удалено'));
  } catch (cause) {
    pushToast(cause instanceof Error && cause.message ? cause.message : t('Не удалось удалить сообщение'), {
      variant: 'error'
    });
  }
}

// Invitations are interactive cards with their own buttons; a context menu on
// top of them would offer actions that do not apply.
function openMessageMenu(message: DirectMessage, event: MouseEvent): void {
  if (isOrdinaryMessage(message)) menu.open(message, event);
}

async function respondToInvite(message: DirectMessage, action: 'accept' | 'decline'): Promise<void> {
  if (inviteResponding.value) return;
  inviteResponding.value = message.id;
  try {
    await lobby.respondRoomInvitation(message, action);
  } catch {
    pushToast(t('Не удалось ответить на приглашение'));
  } finally {
    inviteResponding.value = '';
  }
}

const canReply = computed(() => contact.value?.canMessage !== false);
// Phones edit in the composer; the desktop edits in place.
const editing = computed(() => {
  if (!portrait || !canReply.value || !menu.editingId) return null;
  const message = messages.value.find((entry) => entry.id === menu.editingId);
  return message ? { id: message.id, text: message.body } : null;
});

async function saveEdit(text: string): Promise<void> {
  const current = editing.value;
  if (!current) return;
  if (text.trim() === current.text.trim()) {
    menu.stopEditing();
    return;
  }
  try {
    await lobby.editMessage(current.id, text);
    if (menu.editingId === current.id) menu.stopEditing();
  } catch (cause) {
    pushToast(cause instanceof Error && cause.message ? cause.message : t('Не удалось изменить сообщение'), {
      variant: 'error'
    });
  }
}

/** The message the full emoji picker was opened for, on a phone. */
const pickingFor = ref('');
function openPicker(messageId: string): void {
  if (portrait) pickingFor.value = messageId;
  else scroll.openReactionPicker(messageId);
}
function pickReaction(emoji: string): void {
  const messageId = pickingFor.value;
  pickingFor.value = '';
  void reactions.toggle(messageId, emoji);
}

const viewing = shallowRef('');
const photos = computed<PhotoViewerItem[]>(() =>
  viewing.value
    ? messages.value.flatMap((message) =>
        (message.attachments ?? [])
          .filter((attachment) => (attachment.kind ?? 'image') === 'image' && attachment.state === 'ready')
          .map((attachment) => ({
            id: attachment.id,
            messageId: message.id,
            src: attachmentVariantUrl(attachment.id, 'processed'),
            downloadHref: attachmentVariantUrl(attachment.id, 'processed', true),
            sender: message.senderId === selfId.value ? t('Вы') : peerName.value,
            time: `${formatChatDayLabel(message.createdAt)}, ${clockTime(message.createdAt)}`
          }))
      )
    : []
);
const reactionsOf = (messageId: string): string[] =>
  reactions
    .forMessage(messageId)
    .filter((summary) => summary.reactedByMe)
    .map((summary) => summary.emoji);

function replyToPhoto(messageId: string): void {
  viewing.value = '';
  const message = messages.value.find((entry) => entry.id === messageId);
  if (message) menu.replyTo(message);
}

// The context menu acts on the message it was opened on.
const menuMessage = computed(() => menu.opened?.message ?? null);
const menuImage = computed(() => menu.opened?.image ?? null);
const menuFromMe = computed(() => menuMessage.value?.senderId === selfId.value);

function onMenuMessage(action: (message: DirectMessage) => void): () => void {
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
</script>

<template>
  <DmContactNotice
    v-if="contact && !contact.isFriend && !official && !deleted"
    class="dm-conversation__contact"
    :contact="contact"
    :request-pending="requestPending"
    :relationship="relationship"
    @add="void addFriend()"
    @accept="void acceptFriend()"
    @block="showBlock = true"
  />
  <div class="dm-conversation__body">
    <div
      ref="scrollElement"
      class="dm-conversation__scroll"
      :class="{ 'dm-conversation__scroll--phone': portrait }"
      @scroll="onScroll"
    >
      <div v-if="lobby.thread.loading" class="dm-conversation__loading" role="status">
        {{ t('Загружаем переписку…') }}
      </div>
      <div v-if="lobby.thread.historyError && !hasMessages" class="dm-conversation__empty">
        {{ lobby.thread.historyError }}
      </div>
      <template v-else-if="!hasMessages && !lobby.thread.loading && !outbox.items.length">
        <EmptyState
          v-if="official"
          class="dm-conversation__support-greeting"
          :title="t('Расскажите, что думаете')"
          :text="
            t(
              'Что улучшить, чего не хватает или что работает не так. Если что-то сломалось, приложите диагностику через «+». Отвечу в этом чате.'
            )
          "
        >
          <template #icon>
            <Avatar :name="peerName" brand :size="48" />
          </template>
        </EmptyState>
        <EmptyState
          v-else
          :title="contact?.canMessage === false ? t('Здесь пока пусто') : t('Здесь пока пусто. Напишите первым!')"
          compact
        />
      </template>
      <div v-else ref="threadElement" class="dm-conversation__thread">
        <div v-if="lobby.thread.historyError" class="dm-conversation__empty">{{ lobby.thread.historyError }}</div>
        <Button
          v-if="lobby.thread.loadingOlder || lobby.thread.hasMoreBefore"
          variant="plain"
          size="sm"
          class="dm-conversation__empty"
          :disabled="lobby.thread.loadingOlder"
          @click="void lobby.loadOlderThread(scroll.element)"
        >
          {{ lobby.thread.loadingOlder ? t('Загружаем…') : t('Показать предыдущие') }}
        </Button>
        <section v-for="day in days" :key="day.key" class="dm-conversation__day" :aria-label="day.label">
          <div class="dm-conversation__day-divider" data-vr-part="chat-day">
            <span class="dm-conversation__day-label">{{ day.label }}</span>
          </div>
          <template v-for="group in day.groups" :key="group.key">
            <div v-if="group.key === unreadStartId" class="dm-conversation__unread">
              <span>{{ t('Новые сообщения') }}</span>
            </div>
            <DmCallEvent
              v-if="group.bubbles[0].call"
              :projection="group.bubbles[0].call"
              :from-me="group.fromMe"
              :peer-id="peerId"
              :peer-name="peerName"
              :created-at="group.bubbles[0].createdAt"
              :data-message-id="group.bubbles[0].id"
              :class="{ 'dm-conversation__call--own': portrait && group.fromMe }"
            />
            <div
              v-else-if="portrait"
              class="dm-group dm-group--phone"
              data-vr-part="message-group"
              :data-vr-state="group.fromMe ? 'self' : undefined"
            >
              <PhoneMessageRow
                v-for="bubble in group.bubbles"
                :key="bubble.id"
                :own="group.fromMe"
                :last="bubble.id === group.bubbles[group.bubbles.length - 1]?.id"
                :inert="!isOrdinaryMessage(bubble)"
                :can-reply="canReply"
                @menu="(event: MouseEvent) => openMessageMenu(bubble, event)"
                @reply="menu.replyTo(bubble)"
                @heart="void reactions.toggle(bubble.id, '❤️')"
              >
                <MessageBubble
                  phone
                  :message="bubble"
                  :text="bubble.body"
                  :author="{ name: peerName, own: group.fromMe }"
                  variant="dm-msg"
                  :maxlength="2000"
                  :first="bubble.id === group.bubbles[0].id"
                  :editing="false"
                  :menu-open="menu.opened?.message.id === bubble.id || menu.editingId === bubble.id"
                  :reactions="reactions"
                  :user-id="selfId"
                  :on-save-edit="saveEdit"
                  @open-photo="(attachmentId: string) => (viewing = attachmentId)"
                  @jump="jumpToMessage"
                >
                  <template v-if="bubble.invite" #card>
                    <DmInviteCard
                      :invite="bubble.invite"
                      :from-me="group.fromMe"
                      :busy="inviteResponding === bubble.id"
                      @respond="(action: 'accept' | 'decline') => void respondToInvite(bubble, action)"
                    />
                  </template>
                  <template #content="{ shown }">
                    <div v-if="shown.text.trim()" class="dm-group__content">
                      <StructuredMessageContent :fallback="shown.text" />
                    </div>
                  </template>
                  <template #footer>
                    <span class="phone-message__meta">
                      <span v-if="bubble.editedAt">{{ t('изм.') }}</span>
                      <time data-vr-part="message-time" :datetime="new Date(bubble.createdAt).toISOString()">{{
                        clockTime(bubble.createdAt)
                      }}</time>
                      <MessageState v-if="group.fromMe" :state="stateOf(bubble)" />
                    </span>
                  </template>
                </MessageBubble>
              </PhoneMessageRow>
            </div>
            <div
              v-else
              class="dm-group"
              data-vr-part="message-group"
              :data-vr-state="group.fromMe ? 'self' : undefined"
            >
              <Pressable
                display="inline-flex"
                class="dm-group__avatar-button dm-group__trigger"
                aria-haspopup="dialog"
                :aria-label="group.fromMe ? t('Ваш профиль') : t('Профиль {p0}', { p0: peerName })"
                @click="openProfile($event, group.fromMe)"
              >
                <HatHint
                  v-slot="{ motion }"
                  :hat="group.fromMe ? undefined : peer?.hat"
                  :label="peerHint?.label"
                  :rule="peerHint?.rule"
                  :action-label="peerHint?.actionLabel"
                  :focusable="false"
                  @action="hatAction"
                >
                  <Avatar
                    class="dm-group__avatar"
                    data-vr-part="message-avatar"
                    :name="group.fromMe ? selfName : peerName"
                    :src="group.fromMe ? self.avatarUrl : peer?.avatarUrl"
                    :color-key="group.fromMe ? self.avatarColorKey : peer?.avatarColorKey"
                    :background="(group.fromMe ? self.avatarAccent : peer?.avatarAccent) || undefined"
                    :brand="!group.fromMe && official"
                    :hat="group.fromMe ? myHats.shownHat : peer?.hat"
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
                    :aria-label="group.fromMe ? t('Ваш профиль') : t('Профиль {p0}', { p0: peerName })"
                    @click="openProfile($event, group.fromMe)"
                  >
                    <EmojiText :text="group.fromMe ? selfName : peerName" /><AccountBadge
                      :badge="badgeOf(group.fromMe ? selfId : peerId)"
                    />
                  </Pressable>
                  <time
                    class="dm-group__time"
                    data-vr-part="message-time"
                    :datetime="new Date(group.bubbles[0].createdAt).toISOString()"
                    >{{ clockTime(group.bubbles[0].createdAt) }}</time
                  >
                </div>
                <MessageBubble
                  v-for="bubble in group.bubbles"
                  :key="bubble.id"
                  :message="bubble"
                  :text="bubble.body"
                  :author="{ name: peerName, own: group.fromMe }"
                  variant="dm-msg"
                  :maxlength="2000"
                  :first="bubble.id === group.bubbles[0].id"
                  :editing="contact?.canMessage !== false && menu.editingId === bubble.id"
                  :menu-open="menu.opened?.message.id === bubble.id"
                  :reactions="reactions"
                  :user-id="selfId"
                  :on-save-edit="
                    async (text: string) => {
                      await lobby.editMessage(bubble.id, text);
                    }
                  "
                  @menu="(event: MouseEvent) => openMessageMenu(bubble, event)"
                  @jump="jumpToMessage"
                  @reply="menu.replyTo(bubble)"
                  @copy="void copyMessageText(bubble.body, pushToast)"
                  @close-edit="menu.stopEditing()"
                >
                  <template v-if="bubble.invite" #card>
                    <DmInviteCard
                      :invite="bubble.invite"
                      :from-me="group.fromMe"
                      :busy="inviteResponding === bubble.id"
                      @respond="(action: 'accept' | 'decline') => void respondToInvite(bubble, action)"
                    />
                  </template>
                  <template #content="{ shown }">
                    <div v-if="shown.text.trim() || (shown.match && bubble.editedAt)" class="dm-group__content">
                      <StructuredMessageContent :fallback="shown.text" /><span
                        v-if="bubble.editedAt"
                        class="dm-group__edited"
                        >{{ t('(изменено)') }}</span
                      >
                    </div>
                  </template>
                  <template v-if="bubble.id === lastOwnId" #footer>
                    <span class="dm-group__state"><MessageState :state="stateOf(bubble)" /></span>
                  </template>
                </MessageBubble>
              </div>
            </div>
          </template>
        </section>
        <OutgoingMessages
          :items="outbox.items"
          :text-of="(outgoing: OutgoingDirectMessage) => outgoing.text"
          :attachments-of="(outgoing: OutgoingDirectMessage) => outgoing.attachmentIds.length"
          :states="portrait ? 'all' : 'last'"
          :phone="portrait"
          @retry="(localId: string) => outbox.retry(localId)"
          @discard="(localId: string) => outbox.discard(localId)"
        />
      </div>
    </div>
    <div v-if="lobby.thread.hasMoreAfter || (portrait && place.away.value)" class="dm-conversation__newest">
      <IconButton
        pill
        variant="filled"
        :size="44"
        :label="arrivedCount ? t('К новым сообщениям: {count}', { count: arrivedCount }) : t('К последнему сообщению')"
        @click="void toNewest()"
      >
        <ChevronDown aria-hidden="true" />
      </IconButton>
      <Badge v-if="arrivedCount" class="dm-conversation__newest-count" :count="arrivedCount" />
    </div>
  </div>

  <DmContactNotice
    v-if="contact && !contact.canMessage"
    class="dm-conversation__contact"
    :contact="contact"
    composer
    :request-pending="requestPending"
    :relationship="relationship"
    @add="void addFriend()"
  />
  <DmComposer
    v-else-if="contact || !lobby.thread.historyError"
    ref="composer"
    v-model:reply-target="menu.replyTarget"
    :peer-id="peerId"
    :self-id="selfId"
    :peer-name="peerName"
    :media="media"
    :typing-label="portrait ? '' : typingLabel"
    :on-edit-last="editLastOwnMessage"
    :portrait="Boolean(portrait)"
    :editing="editing"
    @save-edit="(text: string) => void saveEdit(text)"
    @cancel-edit="menu.stopEditing()"
    @jump="jumpToMessage"
  />

  <MessageContextMenu
    v-if="menu.opened"
    open
    :x="menu.opened.x"
    :y="menu.opened.y"
    :quick-reactions="quickReactions"
    :active-reactions="menu.activeReactions"
    :can-react="Boolean(selfId)"
    :sheet="portrait"
    :can-edit="menuFromMe && contact?.canMessage !== false"
    :can-delete="menuFromMe"
    :on-copy-image="onMenuImage((image) => void copyMessageImage(image, pushToast))"
    :on-download-image="onMenuImage((image) => downloadAttachment(image))"
    :on-react="(emoji: string) => onMenuMessage((message) => void reactions.toggle(message.id, emoji))()"
    :on-open-reaction-picker="() => onMenuMessage((message) => openPicker(message.id))()"
    :on-reply="contact?.canMessage === false ? undefined : onMenuMessage((message) => menu.replyTo(message))"
    :on-copy="
      portrait && !menuMessage?.body
        ? undefined
        : onMenuMessage((message) => void copyMessageText(message.body, pushToast))
    "
    :on-edit="contact?.canMessage === false ? undefined : onMenuMessage((message) => menu.edit(message.id))"
    :on-delete="onMenuMessage((message) => void deleteMessage(message.id))"
    :on-report="menuFromMe ? undefined : onMenuMessage((message) => menu.report(message.id))"
    @close="menu.close()"
  >
    <template v-if="portrait && menuMessage" #preview>
      <div class="phone-message phone-message--last" :class="{ 'phone-message--own': menuFromMe }">
        <MessageBubble
          phone
          :message="menuMessage"
          :text="menuMessage.body"
          :author="{ name: peerName, own: menuFromMe }"
          variant="dm-msg"
          :maxlength="2000"
          first
          :editing="false"
          :menu-open="false"
          :reactions="reactions"
          :user-id="undefined"
          :on-save-edit="saveEdit"
        >
          <template #content="{ shown }">
            <div v-if="shown.text.trim()" class="dm-group__content">
              <StructuredMessageContent :fallback="shown.text" />
            </div>
          </template>
          <template #footer>
            <span class="phone-message__meta">
              <span>{{ clockTime(menuMessage.createdAt) }}</span>
              <MessageState v-if="menuFromMe" :state="stateOf(menuMessage)" />
            </span>
          </template>
        </MessageBubble>
      </div>
    </template>
  </MessageContextMenu>

  <ReactionSheet v-if="pickingFor" :frequent-emoji="quickReactions" @pick="pickReaction" @close="pickingFor = ''" />

  <PhotoViewer
    v-if="viewing && photos.some((photo) => photo.id === viewing)"
    :items="photos"
    :start-id="viewing"
    :quick-reactions="quickReactions"
    :reactions-of="reactionsOf"
    :can-reply="canReply"
    @close="viewing = ''"
    @reply="replyToPhoto"
    @react="(messageId: string, emoji: string) => void reactions.toggle(messageId, emoji)"
  />

  <ReportMessageDialog
    v-if="menu.reportedId"
    :target="{ kind: 'direct_message', messageId: menu.reportedId }"
    @close="menu.closeReport()"
    @reported="(message: string) => pushToast(message)"
  />
  <BlockContactDialog
    v-if="showBlock && peer"
    :user="peer"
    @close="showBlock = false"
    @confirm="void blockContact($event)"
  />
</template>
