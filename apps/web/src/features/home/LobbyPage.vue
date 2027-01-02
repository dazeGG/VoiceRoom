<script setup lang="ts">
import { IconButton, Splitter, type SplitterSize, OverlayPresence } from '@voiceroom/ui-kit/components';
import { PanelLeftClose, PanelLeftOpen } from '@lucide/vue';
import { OFFICIAL_ACCOUNT_ID } from '@voiceroom/shared/official-account';
import { t } from '@/shared/i18n';
import type { InboxItem } from '@voiceroom/shared/contracts/notifications';
import type { RoomCreationButton } from '@voiceroom/shared/contracts/rooms';
import {
  computed,
  defineAsyncComponent,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  useTemplateRef,
  watch
} from 'vue';
import type { AuthUser, OwnedRoom } from '@/api/auth';
import { getAppRealtime } from '@/api/realtime';
import { createRoom } from '@/api/rooms';
import { useProfileCardUiStore } from '@/entities/profile-card/profile-card-ui.store';
import { clientRoomName } from '@voiceroom/call/engine';
import { provideRoomShell } from '@/features/room/shell';
import { provideRoomSocial } from '@/features/room/social';
import { useRoomUiStore } from '@/features/room/room-ui.store';
import { useScreenUiStore } from '@voiceroom/call/engine';
import { useVoiceSessionStore } from '@voiceroom/call/engine';
import { loadRoomPage } from '@/features/room/prefetch';
import { loadPhoneHome } from './load-lobby';
import { usePhoneLayout } from '@/platform/phone-layout';
import { useMobileCallUiStore } from '@/features/room/mobile-call-ui.store';
import { useFriendCallStore } from '@/features/friend-call/friend-call.store';
import { useRoute, useRouter } from 'vue-router';
import { useSessionStore } from '@/features/auth/session.store';
import { usePageStore } from '@/stores/page.store';
import { DM_CALL_CHAT_HASH } from '@/shared/app-home';
import { bindLobbyNotifications } from '@/shared/notifications/notification-open';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import { displayNameOf } from '@/shared/utils/display-name';
import { extractRoomId } from '@/shared/utils/room';
import CreateRoomDialog from './components/CreateRoomDialog.vue';
import LobbyAccountDialogs from './components/LobbyAccountDialogs.vue';
import NotificationInbox from './components/NotificationInbox.vue';
import OpenInAppScreen from './components/OpenInAppScreen.vue';
import RoomSwitchDialog from './components/RoomSwitchDialog.vue';
import DmView from './components/lobby/DmView.vue';
import LobbyRoomSettingsDialog from './components/lobby/LobbyRoomSettingsDialog.vue';
import NewChatDialog from './components/lobby/NewChatDialog.vue';
import PeopleView from './components/lobby/PeopleView.vue';
import RoomBrowseView from './components/lobby/RoomBrowseView.vue';
import RoomPreviewView from './components/lobby/RoomPreviewView.vue';
import Sidebar from './components/lobby/Sidebar.vue';
import SidebarRail from './components/lobby/SidebarRail.vue';
import VoiceHome from './components/lobby/VoiceHome.vue';
import { ProfileCardHost } from './components/profile-card';
import { useActiveFriendCall, type ActiveVoice } from './model/active-voice';
import { syncLobbyWithDesktop } from './model/desktop-sync';
import { syncEmbeddedRoomDocument } from './model/embedded-room-document';
import type { FriendMenuTarget } from './model/friend-menu';
import { provideLobby } from './model/lobby-context';
import { useLobbyStore } from './model/lobby.store';
import { followPhoneHistory } from './model/use-phone-history';
import { usePhoneShell } from './model/use-phone-shell';
import { useAccountPrompts } from './model/use-account-prompts';
import { useLobbyNotifications } from './model/use-lobby-notifications';
import { useLobbyRooms } from './model/use-lobby-rooms';
import { useLobbyRouting } from './model/use-lobby-routing';
import { useLobbySidebar } from './model/use-lobby-sidebar';
import { useStaffAccess } from './model/use-staff-access';
import { useRoomNavigationStore } from './model/room-navigation.store';
import { roomDisplayName } from './model/rooms';
import type { ToastOptions } from './model/toasts.store';

const RoomPage = defineAsyncComponent(() => loadRoomPage().then(({ default: page }) => page));
const PhoneHome = defineAsyncComponent(loadPhoneHome);

const lobby = useLobbyStore();
provideLobby(lobby);

// From the settings: close them and open the chat with the developer.
function writeDeveloper(): void {
  prompts.closeSettings();
  phone.leaveScreens(() => void lobby.openDm(OFFICIAL_ACCOUNT_ID));
}

// Rooms shown inside the lobby see the account's friends through this.
provideRoomSocial(lobby.roomSocial);

const props = defineProps<{
  user: AuthUser;
  loggingOut: boolean;
  /** Open the new-room dialog for an entry action outside the lobby. */
  createRoomOnOpen?: RoomCreationButton | undefined;
}>();

const emit = defineEmits<{
  logout: [];
  toast: [message: string, options?: ToastOptions];
}>();

function toast(...args: [message: string, options?: ToastOptions]): void {
  emit('toast', ...args);
}

const navigation = useRoomNavigationStore();
const session = useSessionStore();
const voiceSession = useVoiceSessionStore();
const roomUi = useRoomUiStore();
const screenUi = useScreenUiStore();
const page = usePageStore();
const appearance = useAppearanceStore();
const mobileCall = useMobileCallUiStore();
const pageHeaderHeight = ref<number>();

const rooms = useLobbyRooms((message) => toast(message));
const { phone: phoneLayout, sideways } = usePhoneLayout();
const router = useRouter();
const routing = useLobbyRouting(lobby, rooms, router, () => phoneLayout.value);
lobby.configure({ onEnterRoom: routing.requestEnterRoom, onBrowse: routing.browseFromLinkedDm });
const calls = useFriendCallStore();
const route = useRoute();
const phoneDm = computed(() => phoneLayout.value && lobby.mode === 'friends' && lobby.view === 'dm');
const staff = useStaffAccess(toast);
const notifications = useLobbyNotifications();
const { list: roomList } = rooms;
const { pendingRoomSwitchId, openInAppRoomId, previewAnchor } = routing;
const { adminUrl, openReports } = staff;
const { open: notificationsOpen } = notifications;
const { profileCardUi } = useProfileCardUiStore();
const chatMenu = shallowRef<FriendMenuTarget | null>(null);
const newChatOpen = ref(false);
const phone = usePhoneShell(lobby, router, () => phoneLayout.value);
const { searching } = phone;
const sidebar = useLobbySidebar(
  () =>
    Boolean(
      chatMenu.value ||
      newChatOpen.value ||
      (profileCardUi.open && profileCardUi.restoreFocus?.closest('#lobby-sidebar'))
    ),
  () => phoneLayout.value
);
const {
  visible: sidebarVisible,
  collapsed: sidebarLayoutCollapsed,
  peeking: sidebarPeeking,
  width: sidebarWidth,
  maxWidth: sidebarMaxWidth,
  dragging: sidebarDragging,
  dragWidth
} = sidebar;
const sidebarToggleLabel = computed(() =>
  sidebarLayoutCollapsed.value ? t('Развернуть боковую панель') : t('Свернуть боковую панель')
);
const sidebarToggle = useTemplateRef<{ control: HTMLElement | null }>('sidebarToggle');
const sidebarHandleId = 'lobby-sidebar-resize';
function commitSidebar(layout: SplitterSize): void {
  if (layout.collapsed && document.activeElement?.id === sidebarHandleId) {
    sidebarToggle.value?.control?.focus();
  }
  sidebar.commit(layout);
}

// What the room shown in the lobby tells it.
provideRoomShell({
  roomLeft: (roomId) => routing.closeLeftRoom(roomId),
  roomsChanged: () => void rooms.refresh(),
  // A phone has no sidebar beside the room: its own header goes back to the lists.
  get back() {
    return phoneLayout.value ? routing.goHome : undefined;
  }
});

const roomLabel = (roomId: string): string => rooms.label(roomId);
const creating = ref(false);
const createButton = ref(props.createRoomOnOpen);
const previewSettingsRoomId = ref('');
const selectedRoomId = computed(() => navigation.viewedRoomId);
const embeddedRoomId = computed(() => navigation.mountedRoomId());
const autoJoinRoomId = computed(() => navigation.joinIntentRoomId);
const connectedVoiceRoomId = computed(() => navigation.getActiveVoiceRoomId());

const prompts = useAccountPrompts({
  user: () => props.user,
  voiceActive: () =>
    Boolean(calls.voice || calls.incoming.length || connectedVoiceRoomId.value || autoJoinRoomId.value),
  lobbyDialogOpen: () =>
    Boolean(createButton.value) ||
    newChatOpen.value ||
    Boolean(previewSettingsRoomId.value || pendingRoomSwitchId.value || openInAppRoomId.value),
  phoneSettings: {
    active: () => phoneLayout.value,
    open: phone.openScreen,
    busy: () => phone.screens.value.length > 0
  },
  onToast: (message, options) => toast(message, options)
});
const { recoveryCodesReminder } = prompts;
watch(phone.screens, (next, previous) => {
  if (previous.includes('security') && !next.includes('security')) {
    prompts.securityHighlight.value = null;
    void prompts.refreshRecoveryCodesReminder();
  }
});

const selectedRoom = computed(() => rooms.find(selectedRoomId.value));
const previewSettingsRoom = computed(() => rooms.find(previewSettingsRoomId.value));
const connectedVoiceRoom = computed(() => rooms.find(connectedVoiceRoomId.value));
// A room the list does not have (a temporary one, or one not kept yet) is
// named by the room client that is connected to it.
const connectedVoiceRoomName = computed(() =>
  connectedVoiceRoom.value
    ? roomDisplayName(connectedVoiceRoom.value)
    : clientRoomName(connectedVoiceRoomId.value) || connectedVoiceRoomId.value || ''
);
const activeFriendCall = useActiveFriendCall();
const activeVoice = computed<ActiveVoice | null>(
  () =>
    activeFriendCall.value ??
    (connectedVoiceRoomId.value
      ? {
          roomName: connectedVoiceRoomName.value.trim() || connectedVoiceRoomId.value,
          avatarUrl: connectedVoiceRoom.value?.avatarUrl ?? null,
          muted: voiceSession.muted,
          deafened: voiceSession.deafened,
          open: routing.openConnectedVoiceRoom,
          toggleMic: voiceSession.toggleActiveVoiceMic,
          toggleDeafen: voiceSession.toggleActiveVoiceDeafen,
          leave: () => void routing.leaveConnectedVoiceRoom()
        }
      : null)
);
const notificationUsers = computed(() =>
  [...lobby.friends]
    .sort((a, b) => (b.lastMessage?.createdAt ?? 0) - (a.lastMessage?.createdAt ?? 0))
    .map((entry) => entry.user)
);
const embeddedRoomVisible = computed(() => navigation.embeddedRoomIsVisible(lobby.mode));
const festiveHeader = computed(
  () => appearance.festiveDecor && !(embeddedRoomVisible.value && mobileCall.isMobileCallActive())
);
const previewAnchorOfSelected = computed(() =>
  selectedRoom.value && previewAnchor.value?.roomId === selectedRoom.value.roomId ? previewAnchor.value : null
);

/** «Найти» in a conversation's profile. */
function searchConversation(peerId: string): void {
  const peer = lobby.conversations.find((chat) => chat.peer.id === peerId)?.peer ?? lobby.thread.peer;
  phone.openSearch(peer?.id === peerId ? { id: peerId, name: displayNameOf(peer) } : null);
}

/** A phone is on its lists, not in a conversation or a room. */
const phoneLists = computed(
  () =>
    phoneLayout.value &&
    !embeddedRoomVisible.value &&
    !(lobby.mode === 'rooms' && selectedRoom.value) &&
    !(lobby.mode === 'friends' && lobby.view === 'dm')
);
const phoneVisible = computed(() => phoneLayout.value && (phoneLists.value || phone.screens.value.length > 0));
/** What a phone has opened over its lists; each has a history entry. */
function phoneScreen(): string | null | undefined {
  if (!phoneLayout.value || phone.screens.value.length) return undefined;
  if (lobby.mode === 'friends' && lobby.view === 'dm') return `dm:${lobby.selectedFriendId ?? ''}`;
  const anchor = previewAnchor.value;
  if (lobby.mode === 'rooms' && anchor && anchor.roomId === selectedRoomId.value)
    return 'mention:' + anchor.roomId + ':' + anchor.messageId;
  if (lobby.mode === 'rooms' && selectedRoomId.value) return `room:${selectedRoomId.value}`;
  if (notificationsOpen.value) return 'notifications';
  return searching.value ? 'search' : null;
}
function reduceInboxMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

function hideLeavingInbox(element: Element): void {
  element.setAttribute('inert', '');
  element.setAttribute('aria-hidden', 'true');
}

function showEnteringInbox(element: Element): void {
  element.removeAttribute('inert');
  element.removeAttribute('aria-hidden');
}

function closePhoneScreen(): void {
  searching.value = false;
  notificationsOpen.value = false;
  routing.goHome();
}

let teardown: (() => void) | undefined;
let stopSessionEnded: (() => void) | undefined;

onMounted(() => {
  stopSessionEnded = getAppRealtime().onSessionEnded(() => {
    if (session.consumeExpectedSessionEnd() || !session.user) return;
    session.clearSession();
    toast(t('Сеанс на этом устройстве завершён. Войдите снова'));
  });
  void rooms.refresh();
  const teardownNotifications = notifications.start();
  const teardownFriends = lobby.init(props.user.id, props.user.doNotDisturb, props.user.presenceStatus);
  const teardownRooms = rooms.follow();
  const teardownStaff = staff.start();
  const teardownRouting = routing.start();
  const stopNotificationOpen = bindLobbyNotifications((target) => {
    phone.leaveScreens(() => {
      void routing.openNotificationTarget(target);
    });
  });
  // After the routing, so that its popstate handler has run before this one.
  const teardownPhoneHistory = followPhoneHistory({ screen: phoneScreen, close: closePhoneScreen }, router);
  prompts.start();
  teardown = () => {
    teardownNotifications();
    teardownFriends();
    teardownRooms();
    teardownStaff();
    teardownPhoneHistory();
    teardownRouting();
    stopNotificationOpen();
    lobby.configure();
  };
});

onBeforeUnmount(() => {
  stopSessionEnded?.();
  teardown?.();
});

// Not an effect: the sync reads the page's screen, and a screen change alone must not run it.
watch(
  () => ({
    mounted: Boolean(embeddedRoomId.value),
    visible: embeddedRoomVisible.value,
    chatOpen: roomUi.chatOpen,
    streamOnStage: screenUi.stageVisible
  }),
  ({ mounted, ...room }) => {
    if (mounted) syncEmbeddedRoomDocument(room);
    else page.lobbyEmbedded = false;
  },
  { immediate: true }
);

syncLobbyWithDesktop({
  get userId() {
    return props.user.id;
  },
  get voiceRoomId() {
    return connectedVoiceRoomId.value || '';
  },
  get friends() {
    return lobby.friends;
  },
  get rooms() {
    return roomList.value;
  },
  onDisconnect: () => void routing.leaveConnectedVoiceRoom()
});

function handleJoin(code: string): void {
  const roomId = extractRoomId(code);
  if (!roomId) {
    toast(t('Введите код комнаты'));
    return;
  }
  routing.requestEnterRoom(roomId);
}

async function handleCreate(payload: { name: string; isStatic: boolean }): Promise<void> {
  if (creating.value || !createButton.value) return;
  creating.value = true;
  try {
    const roomId = await createRoom({ ...payload, button: createButton.value });
    createButton.value = undefined;
    routing.requestEnterRoom(roomId, 'created');
    if (payload.isStatic) void rooms.refresh();
    toast(t('Комната создана'));
  } catch (error) {
    toast(error instanceof Error && error.message ? error.message : t('Не удалось создать комнату'));
  } finally {
    creating.value = false;
  }
}

function openPeople(): void {
  lobby.showPeople();
}

function openNewChat(userId: string): void {
  newChatOpen.value = false;
  sidebar.hidePreview();
  void lobby.openDm(userId);
}

function openNotification(item: InboxItem): void {
  notificationsOpen.value = false;
  phone.leaveScreens(() => routing.openRoomMessage(item.roomId, item.sourceMessageId));
}

function openSettingsOf(room: OwnedRoom): (() => void) | undefined {
  return room.relationship === 'owner' ? () => (previewSettingsRoomId.value = room.roomId) : undefined;
}

function closeViewedRoomAndRefresh(): void {
  routing.closeViewedRoom();
  void rooms.refresh();
}

function roomDeleted(): void {
  previewSettingsRoomId.value = '';
  routing.closeViewedRoom();
  void rooms.refresh();
}
</script>

<template>
  <Splitter
    v-model:collapsed="sidebarLayoutCollapsed"
    side-class="lobby-shell__side"
    class="lobby-shell"
    data-vr-part="app"
    :class="{
      'lobby-shell--sidebar-collapsed': sidebarLayoutCollapsed,
      'lobby-shell--sidebar-peeking': sidebarPeeking,
      'lobby-shell--resizing': sidebarDragging,
      'lobby-shell--festive': festiveHeader,
      'lobby-shell--portrait': phoneLayout
    }"
    :style="{
      '--lv-side-w': `${dragWidth ?? sidebarWidth}px`,
      '--lobby-page-header-height': pageHeaderHeight === undefined ? undefined : `${pageHeaderHeight}px`
    }"
    :size="sidebarWidth"
    :min-size="sidebar.minWidth"
    :max-size="sidebarMaxWidth"
    :collapsed-size="48"
    :handle-id="sidebarHandleId"
    :label="t('Ширина боковой панели')"
    @dragging="sidebar.setDragging"
    @resize="sidebar.resize"
    @commit="commitSidebar"
  >
    <template #side>
      <div
        v-if="!phoneLayout"
        class="lobby-shell__sidebar"
        @pointerover="sidebar.showPreview"
        @pointerleave="sidebar.hidePreview"
      >
        <SidebarRail
          v-if="sidebarLayoutCollapsed"
          :inert="sidebarVisible"
          :user="user"
          :active-voice="activeVoice"
          :festive-header="festiveHeader"
          @open-people="openPeople"
        />
        <IconButton
          ref="sidebarToggle"
          class="lobby-shell__sidebar-toggle"
          aria-controls="lobby-sidebar"
          :aria-expanded="sidebarVisible"
          neutral-expanded
          :label="sidebarToggleLabel"
          tooltip-side="bottom"
          :size="32"
          @click="sidebar.toggle"
        >
          <PanelLeftClose v-if="!sidebarLayoutCollapsed" aria-hidden="true" />
          <PanelLeftOpen v-else aria-hidden="true" />
        </IconButton>
        <Transition name="lobby-sidebar-peek" :css="sidebarLayoutCollapsed && !sidebarDragging">
          <Sidebar
            v-show="sidebarVisible"
            id="lobby-sidebar"
            v-model:chat-menu="chatMenu"
            :aria-hidden="!sidebarVisible"
            :inert="!sidebarVisible"
            :user="user"
            :admin-url="adminUrl"
            :admin-badge="openReports"
            :notifications-open="notificationsOpen"
            :notification-unread-count="notifications.inbox.unreadCount"
            :active-voice="activeVoice"
            :festive-header="festiveHeader"
            @go-home="routing.goHome"
            @open-people="openPeople"
            @new-chat="newChatOpen = true"
            @open-settings="prompts.openSettings"
            @open-notifications="notifications.toggle"
            @toast="(message: string) => toast(message)"
          />
        </Transition>
      </div>
    </template>

    <main class="lobby-shell__main" :aria-label="t('Главная VoiceRoom')">
      <div v-if="embeddedRoomId" class="lobby-shell__room" :hidden="!embeddedRoomVisible || phoneVisible">
        <RoomPage
          :key="embeddedRoomId"
          :embedded-room-id="embeddedRoomId"
          :auto-join="autoJoinRoomId === embeddedRoomId"
          :explicit-auto-join="autoJoinRoomId === embeddedRoomId && navigation.explicitJoin"
          :settings-open="prompts.settingsOpen.value"
        />
      </div>

      <PhoneHome
        v-if="phoneVisible || phone.screens.value.length"
        v-show="phoneVisible"
        :shell="phone"
        :user="user"
        :active-voice="activeVoice"
        :rooms="roomList"
        :admin-url="adminUrl"
        :admin-badge="openReports"
        :unread-notifications="notifications.inbox.unreadCount"
        :recovery-codes-reminder="recoveryCodesReminder"
        :recovery-codes="prompts.recoveryCodes.value"
        :settings-users="notificationUsers"
        :security-highlight="prompts.securityHighlight.value"
        :inbox="notifications.inbox"
        :room-label="roomLabel"
        :logging-out="loggingOut"
        @new-chat="newChatOpen = true"
        @open-room="routing.previewRoom"
        @create-room="createButton = 'lobby'"
        @join-code="handleJoin"
        @rooms-changed="rooms.refresh"
        @open-room-settings="(roomId: string) => (previewSettingsRoomId = roomId)"
        @open-mention="openNotification"
        @write-developer="writeDeveloper"
        @logout="emit('logout')"
        @open-recovery-codes="prompts.openSecuritySettings('recovery-codes')"
        @snooze-recovery-codes="prompts.snoozeRecoveryCodes"
        @toast="toast"
      />
      <template v-if="!phoneVisible">
        <RoomBrowseView
          v-if="
            lobby.mode === 'rooms' &&
            selectedRoom &&
            connectedVoiceRoomId &&
            selectedRoom.roomId !== connectedVoiceRoomId
          "
          :user="user"
          :room="selectedRoom"
          :on-open-settings="openSettingsOf(selectedRoom)"
          @header-resize="pageHeaderHeight = $event"
          @enter="routing.requestEnterRoom(selectedRoom.roomId)"
          @back="routing.closeViewedRoom"
          @rooms-changed="closeViewedRoomAndRefresh"
          @toast="(message: string) => toast(message)"
        />
        <!-- Keyed on the anchor so a second mention in a room already on screen
           still reopens its chat on the new message. -->
        <RoomPreviewView
          v-else-if="lobby.mode === 'rooms' && selectedRoom && (!embeddedRoomId || !embeddedRoomVisible)"
          :key="previewAnchorOfSelected?.messageId ?? ''"
          :user="user"
          :room="selectedRoom"
          :initial-panel="previewAnchorOfSelected ? 'chat' : null"
          :around-message-id="previewAnchorOfSelected?.messageId"
          :on-open-settings="openSettingsOf(selectedRoom)"
          @header-resize="pageHeaderHeight = $event"
          @enter="routing.requestEnterRoom(selectedRoom.roomId)"
          @back="routing.closeViewedRoom"
          @rooms-changed="closeViewedRoomAndRefresh"
          @toast="(message: string) => toast(message)"
        />
        <DmView
          v-else-if="lobby.mode === 'friends' && lobby.view === 'dm'"
          :key="lobby.selectedFriendId ?? ''"
          :self="user"
          :portrait="phoneDm"
          :sideways="sideways"
          :mobile-chat="route.hash === DM_CALL_CHAT_HASH"
          @update:mobile-chat="routing.setMobileCallChat"
          @back="routing.goHome"
          @search="searchConversation"
        />
        <PeopleView
          v-else-if="lobby.mode === 'friends' && lobby.view === 'people'"
          :user="user"
          @toast="(message: string) => toast(message)"
        />
        <VoiceHome
          v-else-if="(lobby.mode === 'rooms' && !embeddedRoomVisible) || lobby.mode === 'friends'"
          :rooms="roomList"
          :recovery-codes-reminder="recoveryCodesReminder"
          @header-resize="pageHeaderHeight = $event"
          @open-room="routing.previewRoom"
          @create-room="createButton = 'lobby'"
          @join-code="handleJoin"
          @rooms-changed="rooms.refresh"
          @open-room-settings="(roomId: string) => (previewSettingsRoomId = roomId)"
          @open-recovery-codes="prompts.openSecuritySettings('recovery-codes')"
          @snooze-recovery-codes="prompts.snoozeRecoveryCodes"
          @toast="(message: string) => toast(message)"
        />
      </template>
    </main>
    <Transition
      name="lobby-inbox"
      :css="!reduceInboxMotion()"
      @before-leave="hideLeavingInbox"
      @before-enter="showEnteringInbox"
    >
      <aside v-if="notificationsOpen" class="lobby-shell__inbox" :aria-label="t('Панель уведомлений')">
        <NotificationInbox
          :inbox="notifications.inbox"
          :room-label="roomLabel"
          :on-close="() => (notificationsOpen = false)"
          @open="openNotification"
        />
      </aside>
    </Transition>
  </Splitter>

  <OverlayPresence :show="newChatOpen">
    <NewChatDialog v-if="newChatOpen" :sheet="phoneLayout" @close="newChatOpen = false" @open="openNewChat" />
  </OverlayPresence>

  <CreateRoomDialog
    :open="Boolean(createButton)"
    :creating="creating"
    @close="createButton = undefined"
    @create="handleCreate"
  />
  <LobbyAccountDialogs
    :prompts="prompts"
    :user="user"
    :notification-users="notificationUsers"
    :notification-rooms="roomList"
    :logging-out="loggingOut"
    @toast="toast"
    @logout="emit('logout')"
    @write-developer="writeDeveloper"
  />
  <LobbyRoomSettingsDialog
    :room="previewSettingsRoom"
    @close="previewSettingsRoomId = ''"
    @saved="rooms.refresh"
    @deleted="roomDeleted"
    @toast="toast"
  />
  <RoomSwitchDialog
    :open="Boolean(pendingRoomSwitchId)"
    :from-name="connectedVoiceRoomName"
    :to-name="rooms.label(pendingRoomSwitchId)"
    @confirm="(dontAskAgain: boolean) => routing.resolveRoomSwitch(true, dontAskAgain)"
    @cancel="routing.resolveRoomSwitch(false)"
  />
  <ProfileCardHost @toast="(message: string) => toast(message)" />
  <OverlayPresence :show="Boolean(openInAppRoomId)">
    <OpenInAppScreen
      v-if="openInAppRoomId"
      @retry="routing.openRoomInApp"
      @continue="routing.continueRoomInBrowser(true)"
      @dismiss="routing.continueRoomInBrowser(false)"
    />
  </OverlayPresence>
</template>
