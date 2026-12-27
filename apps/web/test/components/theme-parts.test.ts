// The names user CSS hangs on: `data-vr-part`, `data-vr-state` and
// `data-vr-locked`. They are a public contract, so every name in THEME_PARTS
// and THEME_STATES has to reach the page from a rendered component. The last
// two tests read what the tests before them rendered; run the file as a whole.

import { render, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { defineComponent, h, nextTick } from 'vue';
import {
  Avatar,
  Badge,
  Button,
  Dialog,
  DropdownMenu,
  MenuItem,
  Popover,
  Splitter,
  TextField,
  Toast,
  Tooltip
} from '@voiceroom/ui-kit/components';
import { ParticipantTile, RoomDock, RoomStage, ScreenStage, StreamTile } from '@voiceroom/call/views';
import { state as roomClientState } from '@voiceroom/call/engine/core/room-runtime.store';
import type { RoomMessage } from '@voiceroom/shared/contracts/messages';
import type { ConversationSummary } from '@voiceroom/shared/contracts/messages';
import type { DirectMessage } from '@/api/dm';
import { useSessionStore } from '@/features/auth/session.store';
import AuthDialog from '@/features/auth/AuthDialog.vue';
import FriendCallSecurity from '@/features/friend-call/FriendCallSecurity.vue';
import DeleteAccountDialog from '@/features/home/components/DeleteAccountDialog.vue';
import RecoveryCodesDialog from '@/features/home/components/RecoveryCodesDialog.vue';
import PromoCodeDialog from '@/features/home/components/settings/PromoCodeDialog.vue';
import SettingsDialog from '@/features/home/components/settings/SettingsDialog.vue';
import ChatRow from '@/features/home/components/lobby/ChatRow.vue';
import DmView from '@/features/home/components/lobby/DmView.vue';
import PeopleView from '@/features/home/components/lobby/PeopleView.vue';
import VoiceCallWidget from '@/features/home/components/lobby/VoiceCallWidget.vue';
import VoiceHome from '@/features/home/components/lobby/VoiceHome.vue';
import LobbyPage from '@/features/home/LobbyPage.vue';
import { LOBBY_KEY } from '@/features/home/model/lobby-context';
import { useLobbyStore } from '@/features/home/model/lobby.store';
import MobileCallTopbar from '@/features/room/components/MobileCallTopbar.vue';
import RoomChatPanel from '@/features/room/components/RoomChatPanel.vue';
import { THEME_PARTS, THEME_STATES } from '@/shared/theme/theme-parts';
import { publicUser } from '../fixtures/answers.ts';
import { stubFetch } from '../fixtures/fetch.ts';
import { installFakeWebSocket } from '../fixtures/fake-websocket.ts';
import { authUser } from '../fixtures/users.ts';
import { defined } from '../helpers/assert.ts';
import { FakeMediaStream } from '../helpers/fake-media.ts';
import { installWebCallPortsForTest } from '../helpers/call-ports.ts';
import { stubMatchMedia } from '../helpers/match-media.ts';
import { stubOverlayDom } from '../helpers/overlay-dom';
import { renderWithApp } from '../helpers/render.ts';
import { stubSplitterLayout } from '../helpers/splitter-layout';
import { lobbyHost } from './harness/lobby-host';

const seenParts = new Set<string>();
const seenStates = new Set<string>();

function collect(): void {
  for (const element of document.querySelectorAll('[data-vr-part]')) {
    seenParts.add(element.getAttribute('data-vr-part') ?? '');
  }
  for (const element of document.querySelectorAll('[data-vr-state]')) {
    for (const state of (element.getAttribute('data-vr-state') ?? '').split(' ')) seenStates.add(state);
  }
}

function parts(name: string): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(`[data-vr-part="${name}"]`)];
}

function part(name: string): HTMLElement {
  return defined(parts(name)[0], name);
}

const state = (element: Element): string | null => element.getAttribute('data-vr-state');

beforeEach(async () => {
  stubOverlayDom();
  // jsdom plays no media; the call views expect the browser's promise.
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  await installWebCallPortsForTest();
  installFakeWebSocket();
  stubMatchMedia();
  stubSplitterLayout();
  stubFetch({});
  localStorage.clear();
});

afterEach(() => {
  collect();
  roomClientState.callE2ee = null;
});

const participant = {
  id: 'peer-a',
  name: 'Вася',
  isLocal: false,
  deafened: false,
  muted: false,
  screen: false,
  speaking: false,
  cameraStream: null,
  statusLabel: ''
};

test('a room tile names itself, its avatar, name and video, and its states follow the props', async () => {
  const props = {
    participant,
    avatar: { initials: 'В', background: '#000', foreground: '#fff', src: null },
    viewing: false,
    mirrored: false,
    screenRequesting: false
  };
  const view = render(ParticipantTile, { props });
  const tile = part('participant');
  expect(tile.hasAttribute('data-vr-state')).toBe(false);
  expect(tile.contains(part('participant-avatar'))).toBe(true);
  expect(part('participant-name').textContent).toContain('Вася');
  expect(parts('avatar')).toEqual([]);

  const video = new FakeMediaStream();
  await view.rerender({
    participant: { ...participant, isLocal: true, speaking: true, muted: true, deafened: true, screen: true }
  });
  expect(state(tile)).toBe('speaking muted deafened sharing self');
  collect();

  await view.rerender({ participant: { ...participant, cameraStream: video } });
  expect(state(tile)).toBe('camera');
  expect(part('participant-video').tagName).toBe('VIDEO');
});

const dock = {
  connection: { stateName: 'connected', label: 'Голос подключен', title: '' },
  callControls: { stateName: 'live', label: 'Выключить микрофон', disabled: false, ariaPressed: false },
  outputControls: { stateName: 'live', label: 'Выключить звук', ariaPressed: false },
  screenControls: { stateName: 'idle', label: 'Показать экран', disabled: false, ariaPressed: false },
  cameraControls: { stateName: 'off', label: 'Включить камеру', disabled: false, ariaPressed: false },
  pushToTalk: false,
  pushToTalkActive: false,
  microphoneMenu: false,
  outputMenu: false,
  cameraMenu: false,
  hideLeaveButton: false,
  showScreenExit: false
} as const;

test('the dock names its area, shell, buttons and leave button, with on and muted', async () => {
  const view = render(RoomDock, { props: dock });
  expect(part('dock-area').contains(part('dock'))).toBe(true);
  const states = () => parts('dock-button').map(state);
  // Microphone, output, camera, screen.
  expect(states()).toEqual(['on', 'on', 'muted', null]);
  expect(part('dock-leave').getAttribute('aria-label')).toBe('Покинуть звонок');

  await view.rerender({
    ...dock,
    callControls: { ...dock.callControls, stateName: 'muted', ariaPressed: true },
    outputControls: { ...dock.outputControls, ariaPressed: true },
    screenControls: { ...dock.screenControls, ariaPressed: true },
    cameraControls: { ...dock.cameraControls, ariaPressed: true }
  });
  expect(states()).toEqual(['muted', 'muted', 'on', 'on']);
});

test('the stage, the screen stage and a screen tile are named', () => {
  render(RoomStage, { props: { hidden: false } });
  render(ScreenStage, {
    props: {
      activeStream: null,
      stageVisible: true,
      uiActive: false,
      showPlaceholder: true,
      showControls: false,
      meta: null,
      volume: { hidden: true, muted: false, valuePercent: 100, maxPercent: 200, ariaLabel: 'Звук' },
      fullscreen: { fullscreen: false, ariaLabel: 'На весь экран' }
    }
  });
  render(StreamTile, {
    props: {
      participant: { id: 'peer-a', name: 'Вася', isLocal: false },
      avatar: { initials: 'В', background: '#000', foreground: '#fff', src: null },
      profileMeta: '',
      hasPreview: false,
      isCollapsed: false,
      isSubscribed: false,
      stream: null
    }
  });
  expect(part('stage')).toBeTruthy();
  expect(part('screen')).toBeTruthy();
  expect(part('screen-tile').getAttribute('aria-label')).toBe('Смотреть стрим Вася');
});

function roomMessage(id: string, peerId: string, text: string, extra: Partial<RoomMessage> = {}): RoomMessage {
  return {
    authorUserId: null,
    avatarAccent: null,
    avatarColorKey: 'blue',
    avatarUrl: null,
    createdAt: Date.now(),
    editedAt: null,
    id,
    name: peerId === 'me' ? 'Я' : 'Ада',
    peerId,
    roomId: 'room',
    text,
    attachments: [],
    ...extra
  };
}

test('the room chat names its pieces; own groups are self and a mention of me is marked', async () => {
  const user = authUser();
  const history = [
    roomMessage('m1', 'me', 'моё'),
    roomMessage('m2', 'ada', '@я смотри VR-2S32M-CVAZE-30D1W', {
      content: {
        version: 1,
        segments: [
          { type: 'mention', userId: user.id, label: 'я' },
          { type: 'text', text: ' смотри VR-2S32M-CVAZE-30D1W' }
        ]
      },
      replyPreview: { messageId: 'm1', deleted: false, author: { name: 'Я' }, text: 'моё' },
      linkPreview: { url: 'https://example.com', title: 'Пример', description: '', siteName: 'example', image: null },
      attachments: [
        {
          id: 'att-1',
          context: 'room',
          order: 0,
          kind: 'image',
          mimeType: 'image/webp',
          bytes: 10,
          width: 10,
          height: 10,
          state: 'ready',
          url: '/api/media/attachments/att-1/preview'
        }
      ]
    })
  ];
  stubFetch({
    // Not a room the account keeps: the panel reads the recent history.
    'GET /api/rooms/room/chat/history?mode=latest&limit=50': {
      status: 403,
      body: { ok: false, error: 'Room is not available', code: 'room_forbidden' }
    },
    'GET /api/rooms/room/chat': { body: { ok: true, roomId: 'room', messages: history } },
    'GET /api/reactions/room/room?ids=m1,m2': {
      body: { ok: true, messages: { m2: [{ emoji: '👍', count: 1, reactedByMe: false, revision: '1' }] } }
    },
    'GET /api/rooms/room/pins': { body: { ok: true, pins: [], count: 0 } },
    'POST /api/rooms/room/read': { body: { ok: true } }
  });
  const pinia = createPinia();
  setActivePinia(pinia);
  useSessionStore(pinia).user = user;
  render(RoomChatPanel, {
    props: { roomId: 'room', peerId: 'me', sessionToken: 'token', resolveDisplayName: () => 'Я', onToast: vi.fn() },
    global: { plugins: [pinia] }
  });
  await screen.findByRole('link', { name: /Пример/ });
  await vi.waitFor(() => expect(part('reaction').textContent).toContain('1'));

  expect(part('chat').contains(part('chat-header'))).toBe(true);
  expect(part('chat').contains(part('composer'))).toBe(true);
  expect(part('composer-input').getAttribute('role')).toBe('textbox');
  expect(part('composer-send').getAttribute('aria-label')).toBe('Отправить');
  expect(parts('message-group').map(state)).toEqual(['self', null]);
  expect(parts('message').map(state)).toEqual([null, 'mention']);
  const theirs = defined(parts('message-group')[1], 'their group');
  // The actions over a message are built when it is first pointed at.
  await userEvent.hover(defined(parts('message')[1], 'their message'));
  for (const name of [
    'message-avatar',
    'message-author',
    'message-time',
    'message-actions',
    'reply',
    'mention',
    'link-preview',
    'theme-card',
    'attachment',
    'reaction'
  ]) {
    expect(theirs.querySelector(`[data-vr-part="${name}"]`), name).not.toBeNull();
  }
  expect(part('chat-day')).toBeTruthy();
  expect(part('typing')).toBeTruthy();
  // The group's avatar answers to its own name, not the general one.
  expect(part('message-avatar').matches('[data-vr-part="avatar"]')).toBe(false);
});

test('a direct message conversation uses the same names as the room chat', async () => {
  const self = authUser({ id: 'me', login: 'me', displayName: 'Я' });
  const ada = authUser({ id: 'ada', login: 'ada', displayName: 'Ада' });
  const pinia = createPinia();
  setActivePinia(pinia);
  const lobby = useLobbyStore(pinia);
  lobby.view = 'dm';
  lobby.selectedFriendId = 'ada';
  lobby.thread.peer = ada;
  const message = (id: string, senderId: string, body: string): DirectMessage => ({
    id,
    senderId,
    recipientId: senderId === 'me' ? 'ada' : 'me',
    body,
    createdAt: 1_000,
    editedAt: null,
    readAt: null,
    invite: null
  });
  lobby.thread.messages = [message('1', 'me', 'привет'), message('2', 'ada', 'и тебе')];
  render(DmView, { props: { self }, global: { plugins: [pinia], provide: { [LOBBY_KEY]: lobby } } });
  await nextTick();

  const chat = part('chat');
  for (const name of [
    'chat-header',
    'chat-day',
    'message-group',
    'message-avatar',
    'message-author',
    'message-time',
    'message',
    'typing',
    'composer',
    'composer-input',
    'composer-send'
  ]) {
    expect(chat.querySelector(`[data-vr-part="${name}"]`), name).not.toBeNull();
  }
  expect(parts('message-group').map(state)).toEqual(['self', null]);
});

function conversation(unreadCount: number): ConversationSummary {
  return {
    peer: { ...publicUser({ id: 'bob', login: 'bob', displayName: 'Боб' }), badge: null },
    lastMessage: { at: Date.now(), kind: 'text', preview: 'Привет', fromMe: false },
    unreadCount,
    isFriend: true,
    muted: false
  };
}

test('a sidebar chat row is current or unread, and keeps no state otherwise', async () => {
  const props = {
    conversation: conversation(0),
    presence: 'online',
    muted: false,
    manualUnread: false,
    selected: false,
    inCall: false
  } as const;
  const view = await renderWithApp(ChatRow, { props });
  const row = screen.getByRole('button', { name: 'Боб' });
  // The kit ListItem passes the name to its button, which user CSS styles.
  expect(part('sidebar-chat')).toBe(row);
  expect(row.hasAttribute('data-vr-state')).toBe(false);
  expect(state(part('avatar'))).toBe('online');

  await view.rerender({ ...props, selected: true, conversation: conversation(2), presence: 'dnd' });
  expect(state(row)).toBe('current unread');
  expect(state(part('avatar'))).toBe('dnd');
  expect(part('badge').textContent?.trim()).toBe('2');
});

test('an avatar says who is speaking and away', async () => {
  const view = render(Avatar, { props: { name: 'Ада' } });
  expect(part('avatar').hasAttribute('data-vr-state')).toBe(false);
  await view.rerender({ name: 'Ада', speaking: true, afk: true, online: true });
  expect(state(part('avatar'))).toBe('speaking away');
});

test('room cards say which room is live and which has unread messages', async () => {
  const room = (roomId: string, name: string, peers: number) => ({
    roomId,
    name,
    peers,
    avatarUrl: null,
    createdAt: 1,
    emptySince: null,
    isStatic: true,
    relationship: 'owner' as const
  });
  await renderWithApp(
    lobbyHost(VoiceHome, {
      rooms: [room('quiet', 'Тихая', 0), room('busy', 'Шумная', 2)],
      onOpenRoom: vi.fn(),
      onCreateRoom: vi.fn(),
      onJoinCode: vi.fn()
    })
  );
  expect(part('home')).toBeTruthy();
  const [busy, quiet] = parts('room-card');
  expect(state(defined(busy, 'busy'))).toBe('live');
  expect(defined(quiet, 'quiet').hasAttribute('data-vr-state')).toBe(false);
});

test('the lobby shell names the app, the sidebar, its head and profile, and the splitter', async () => {
  stubFetch({
    'GET /api/dm/conversations': { body: { ok: true, conversations: [] } },
    'GET /api/auth/rooms': { body: { ok: true, rooms: [] } },
    'GET /api/friends': { body: { ok: true, incomingRequestCount: 0, friends: [] } },
    'GET /api/friends/requests': { body: { ok: true, incoming: [], outgoing: [] } }
  });
  await renderWithApp(LobbyPage, {
    props: { user: authUser(), loggingOut: false, onLogout: vi.fn(), onToast: vi.fn() }
  });
  const app = part('app');
  for (const name of ['sidebar', 'sidebar-head', 'sidebar-profile', 'splitter']) {
    expect(app.querySelector(`[data-vr-part="${name}"]`), name).not.toBeNull();
  }
});

test('the friend list, the current call card and the call header are named', async () => {
  await renderWithApp(lobbyHost(PeopleView, { user: authUser() }));
  expect(part('people')).toBeTruthy();

  await renderWithApp(VoiceCallWidget, {
    props: {
      voice: {
        roomName: 'Кухня',
        avatarUrl: null,
        muted: false,
        deafened: false,
        open: vi.fn(),
        toggleMic: vi.fn(),
        toggleDeafen: vi.fn(),
        leave: vi.fn()
      }
    }
  });
  expect(part('sidebar-call')).toBeTruthy();

  await renderWithApp(MobileCallTopbar, {
    props: {
      friendCall: {
        peer: { id: 'bob', displayName: 'Боб', avatarUrl: null, avatarColorKey: '', avatarAccent: null },
        subtitle: 'В звонке',
        timed: false
      }
    }
  });
  expect(part('topbar').textContent).toContain('Боб');
});

test('kit controls and overlays are named', async () => {
  const user = userEvent.setup();
  render(
    defineComponent(() => () => [
      h(Button, null, () => 'Сохранить'),
      h(TextField),
      h(Badge, { count: 3 }),
      h(Splitter, { size: 200, minSize: 100, maxSize: 300, label: 'Ширина' }),
      h(Tooltip, { text: 'Подсказка' }, () => h(Button, null, () => 'Наведи')),
      h(Popover, null, {
        trigger: ({ toggle }: { toggle: () => void }) => h(Button, { onClick: toggle }, () => 'Панель'),
        content: () => h('p', 'Внутри')
      }),
      h(DropdownMenu, null, {
        trigger: () => h(Button, null, () => 'Меню'),
        content: () => h(MenuItem, { label: 'Пункт' })
      }),
      h(Toast, { toasts: [{ id: 'saved', message: 'Сохранено' }], onDismiss: () => {} })
    ])
  );
  await user.hover(screen.getByRole('button', { name: 'Наведи' }));
  await vi.waitFor(() => expect(part('tooltip').textContent).toContain('Подсказка'));
  collect();
  await user.click(screen.getByRole('button', { name: 'Панель' }));
  await vi.waitFor(() => expect(part('popover').textContent).toContain('Внутри'));
  expect(part('toast').textContent).toContain('Сохранено');
  collect();
  await user.click(screen.getByRole('button', { name: 'Меню' }));
  await vi.waitFor(() => expect(part('menu').contains(part('menu-item'))).toBe(true));
  expect(part('button').textContent).toContain('Сохранить');
  expect(part('input').querySelector('input')).not.toBeNull();
});

test('a dialog names its overlay and card', async () => {
  render(Dialog, { props: { open: true, title: 'Окно' } });
  await screen.findByRole('dialog', { name: 'Окно' });
  expect(part('dialog-overlay').contains(part('dialog'))).toBe(true);
  expect(part('dialog-overlay').hasAttribute('data-vr-locked')).toBe(false);
});

function lockedSurface(element: Element): boolean {
  return element.closest('[data-vr-locked]') !== null;
}

test.each([
  ['sign-in', () => renderWithApp(AuthDialog, { props: { mode: 'login', onAuthenticated: vi.fn() } })],
  ['registration', () => renderWithApp(AuthDialog, { props: { mode: 'register', onAuthenticated: vi.fn() } })],
  ['account deletion', () => renderWithApp(DeleteAccountDialog, { props: { open: true, onClose: vi.fn() } })],
  [
    'recovery codes',
    () => renderWithApp(RecoveryCodesDialog, { props: { open: true, login: 'anya', onClose: vi.fn() } })
  ],
  ['promo code', () => renderWithApp(PromoCodeDialog, { props: { onClose: vi.fn() } })],
  [
    'settings',
    () =>
      renderWithApp(SettingsDialog, {
        props: {
          tab: 'profile',
          user: authUser(),
          notificationUsers: [],
          notificationRooms: [],
          loggingOut: false,
          securityHighlight: null,
          onClose: vi.fn()
        }
      })
  ]
])('the %s dialog is locked, overlay included', async (_name, open) => {
  await open();
  const dialog = await screen.findByRole('dialog');
  const overlay = dialog.closest('[data-vr-part="dialog-overlay"]');
  expect(defined(overlay, 'overlay').hasAttribute('data-vr-locked')).toBe(true);
});

test('the call safety code is locked, the panel it opens included', async () => {
  roomClientState.callE2ee = { phase: 'secured', code: ['🦊', '🍉', '🚀', '🐢'], failure: null };
  render(FriendCallSecurity, { props: { peerPresent: true } });
  const lock = screen.getByRole('button', { name: 'Звонок защищён сквозным шифрованием' });
  expect(lockedSurface(lock)).toBe(true);
  await userEvent.click(lock);
  const panel = await screen.findByRole('dialog');
  expect(lockedSurface(panel)).toBe(true);
  expect(within(panel).getByText(/Сравните эмодзи/)).toBeTruthy();
});

test('every part in the contract is rendered by some component', () => {
  expect(THEME_PARTS.filter((name) => !seenParts.has(name))).toEqual([]);
  expect([...seenParts].filter((name) => !THEME_PARTS.some((known) => known === name))).toEqual([]);
});

test('every state in the contract is rendered by some component', () => {
  expect(THEME_STATES.filter((name) => !seenStates.has(name))).toEqual([]);
  expect([...seenStates].filter((name) => !THEME_STATES.some((known) => known === name))).toEqual([]);
});
