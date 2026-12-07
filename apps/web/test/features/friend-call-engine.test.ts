import { fireEvent, screen, within } from '@testing-library/vue';
import { defineComponent, h } from 'vue';
import { expect, onTestFinished, test, vi } from 'vitest';
import type { CallAnswer, CallBootstrap } from '@voiceroom/shared/contracts/rings';
import { useVoiceSessionStore } from '@voiceroom/call/engine';
import type { NativeVoiceBridge } from '@voiceroom/call/engine/desktop-capabilities';
import type { PrivateCommands } from '@voiceroom/call/engine/native-private-api';
import { getCallPorts } from '@voiceroom/call/engine/ports';
import { useSessionStore } from '@/features/auth/session.store';
import FriendCallHost from '@/features/friend-call/FriendCallHost.vue';
import { useFriendCallStore } from '@/features/friend-call/friend-call.store';
import LobbyPage from '@/features/home/LobbyPage.vue';
import { useToastsStore } from '@/features/home/model/toasts.store';
import { APP_HOME } from '@/shared/app-home';
import { stubFetch } from '../fixtures/fetch';
import { FakeWebSocket, installFakeWebSocket } from '../fixtures/fake-websocket';
import { authUser } from '../fixtures/users';
import { installWebCallPortsForTest } from '../helpers/call-ports';
import { renderWithApp } from '../helpers/render';
import { stubOverlayDom } from '../helpers/overlay-dom';
import { stubMatchMedia } from '../helpers/match-media';
import { stubSplitterLayout } from '../helpers/splitter-layout';

const connect = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@voiceroom/call/engine/services/microphone-service', async (original) => ({
  ...(await original<object>()),
  openLocalMicrophone: vi.fn(async () => {
    throw new DOMException('Permission denied', 'NotAllowedError');
  })
}));
vi.mock('@voiceroom/call/engine/services/livekit-service', async (original) => ({
  ...(await original<object>()),
  connectLiveKitRoom: connect,
  syncRemoteVideoVisibility: vi.fn()
}));

test('browsing away and opening the DM from the rail retains one voice join with microphone permission denied', async () => {
  installFakeWebSocket();
  stubOverlayDom();
  stubMatchMedia();
  stubSplitterLayout();
  window.history.replaceState(null, '', APP_HOME);
  onTestFinished(() => window.history.replaceState(null, '', APP_HOME));
  const self = authUser();
  const peer = authUser({ id: 'ada', displayName: 'Ада' });
  const now = Date.now();
  const rooms: CallBootstrap = { ok: true, enabled: true, activeCalls: [], incoming: [], missed: [], serverNow: now };
  const outgoing: CallAnswer = {
    ok: true,
    disposition: 'start',
    call: {
      id: 'add6d72c-141d-4023-b41b-17cdf25526ef',
      caller: self,
      recipient: peer,
      attempt: 1,
      attemptInviterUserId: self.id,
      phase: 'ringing',
      attemptResult: 'pending',
      revision: 1,
      ringingExpiresAt: now + 45_000,
      aloneDeadline: now + 300_000,
      startedAt: now,
      firstConnectedAt: null,
      endedAt: null,
      durationMs: 0,
      endReason: null,
      endedByUserId: null,
      allowedActions: ['leave'],
      serverNow: now,
      messageId: 'voice-message'
    },
    voiceAdmission: {
      roomId: 'opaque-room',
      peerId: 'seat-local',
      seatToken: 'a99357f4-dad9-4a77-9ff4-bf139989e489'
    }
  };
  const requests = stubFetch({
    '/api/call-rings': { body: rooms },
    'POST /api/call-rings': { body: outgoing }
  });

  const App = defineComponent(() => {
    const session = useSessionStore();
    return () => [h(FriendCallHost), session.user ? h(LobbyPage, { user: session.user, loggingOut: false }) : null];
  });
  const page = await renderWithApp(App, { route: APP_HOME });
  await installWebCallPortsForTest();
  const session = useSessionStore(page.pinia);
  const calls = useFriendCallStore(page.pinia);
  const voice = useVoiceSessionStore(page.pinia);
  session.setUser(self);
  const socket = FakeWebSocket.latest();
  socket.open();
  socket.receive({ type: 'ready', payload: { userId: self.id } });
  await vi.waitFor(() => expect(calls.enabled).toBe(true));
  await calls.dial(peer.id);
  await vi.waitFor(() => expect(voice.roomId).toBe('opaque-room'));
  expect(page.router.currentRoute.value.path).toBe(APP_HOME);
  expect(page.router.currentRoute.value.query).toEqual({ dm: peer.id });
  const dm = () => screen.getByRole('region', { name: 'Личные сообщения' });
  expect(within(dm()).getByRole('region', { name: 'Звонок: Ада' })).toBeTruthy();
  expect(voice.muted).toBe(true);
  const dock = within(dm()).getByRole('group', { name: 'Управление звонком' });
  expect(within(dock).getByRole('button', { name: 'Завершить' })).toBeTruthy();
  expect(useToastsStore(page.pinia).items).toContainEqual(
    expect.objectContaining({
      message: 'Не удалось включить микрофон',
      description: 'Разрешите доступ к микрофону в браузере'
    })
  );
  expect(requests.calls.some(({ url }) => url === '/api/rooms/opaque-room')).toBe(false);
  expect(socket.sent.map(({ type }) => type)).toContain('call.voice.join');
  expect(socket.sent.map(({ type }) => type)).not.toContain('room.join');

  await fireEvent.click(screen.getByRole('button', { name: /VoiceRoom/ }));
  await vi.waitFor(() => expect(page.router.currentRoute.value.query).toEqual({}));
  expect(screen.queryByRole('region', { name: 'Звонок: Ада' })).toBeNull();
  expect(voice.roomId).toBe('opaque-room');
  const rail = screen.getByRole('region', { name: 'Активный звонок' });
  await fireEvent.click(within(rail).getByRole('button', { name: 'Вернуться в звонок' }));
  const reopened = await screen.findByRole('region', { name: 'Личные сообщения' });
  expect(within(reopened).getByRole('region', { name: 'Звонок: Ада' })).toBeTruthy();
  expect(page.router.currentRoute.value.query).toEqual({ dm: peer.id });
  expect(socket.sent.filter(({ type }) => type === 'call.voice.join')).toHaveLength(1);
  expect(connect).toHaveBeenCalledOnce();
  expect(voice.roomId).toBe('opaque-room');
  page.unmount();
  expect(voice.roomId).toBeNull();
});

test('a private call stays mounted during browser handoff and leaves with the replacement proof', async () => {
  installFakeWebSocket();
  connect.mockClear();
  const self = authUser();
  const peer = authUser({ id: 'ada', displayName: 'Ада' });
  const callId = 'cafe0000-0000-4000-8000-000000000001';
  const roomId = 'opaque-room';
  const peerId = 'c-' + '1'.repeat(32);
  const remote = 'c-' + '2'.repeat(32);
  const seatToken = crypto.randomUUID();
  const fresh = { roomId, peerId: 'c-' + '3'.repeat(32), seatToken: crypto.randomUUID() };
  const generation = '4'.repeat(32);
  const now = Date.now();
  const call: CallAnswer['call'] = {
    id: callId,
    caller: self,
    recipient: peer,
    attempt: 1,
    attemptInviterUserId: self.id,
    phase: 'connected',
    attemptResult: 'accepted',
    revision: 4,
    ringingExpiresAt: now + 45_000,
    aloneDeadline: null,
    startedAt: now,
    firstConnectedAt: now,
    endedAt: null,
    durationMs: 0,
    endReason: null,
    endedByUserId: null,
    allowedActions: ['leave'],
    seats: [self, peer].map(({ id }) => ({ userId: id, status: 'present', reconnectUntil: null })),
    serverNow: now,
    messageId: 'voice-message'
  };
  const nativePath = `/api/call-rings/${callId}/native-voice`;
  const actionPath = `/api/call-rings/${callId}/actions`;
  const requests = stubFetch({
    '/api/call-rings': { body: { ok: true, enabled: true, activeCalls: [], incoming: [], missed: [], serverNow: now } },
    'POST /api/call-rings': {
      body: { ok: true, disposition: 'start', call, voiceAdmission: { roomId, peerId, seatToken } }
    },
    [nativePath]: {
      body: {
        ok: true,
        callId,
        roomId,
        room: roomId,
        identity: peerId,
        peer: remote,
        generation,
        url: 'wss://test.invalid',
        token: 'scoped',
        ttlSeconds: 30
      }
    },
    [nativePath + '/activate']: { body: { ok: true } },
    [nativePath + '/browser']: () => {
      socket.receive({
        type: 'call.state',
        payload: {
          call: {
            ...call,
            phase: 'connecting',
            revision: 5,
            seats: [
              { userId: self.id, status: 'reconnecting', reconnectUntil: now + 30_000 },
              { userId: peer.id, status: 'present', reconnectUntil: null }
            ]
          }
        }
      });
      return { body: { ok: true, voiceAdmission: fresh } };
    },
    [actionPath]: { body: { ok: true, disposition: 'open', call } }
  });
  function privateCommand<K extends keyof PrivateCommands>(input: {
    callId: string;
    generation: string;
    command: K;
    payload: PrivateCommands[K][0];
  }): Promise<PrivateCommands[K][1]>;
  async function privateCommand({ command }: { command: keyof PrivateCommands }): Promise<unknown> {
    switch (command) {
      case 'private-status':
        return { phase: 'secured', code: ['🐶', '🐱', '🐭', '🐰'], failure: null };
      case 'owner-processing':
        return { applied: true };
      case 'owner-arm':
        return { armed: true };
      case 'owner-mic':
        return { enabled: false };
      case 'private-media-open':
        throw new Error('private_media_ineligible');
      default:
        throw new Error('Unexpected private command');
    }
  }
  const bridge: NativeVoiceBridge = {
    getCapability: async () => ({
      available: true,
      protocol: { major: 1, minor: 3 },
      privateVersion: 1,
      privateMediaVersion: 2,
      ownerAudio: { profile: 'webrtc-apm', maxGain: 2, noiseModes: ['browser', 'off', 'rnnoise'] }
    }),
    startPrivate: async () => ({ ok: true }),
    privateCommand,
    awaitCaptureCutoff: async () => true,
    update: async () => ({ ok: true }),
    start: vi.fn(),
    stop: vi.fn(async () => {}),
    listOutputs: async () => [],
    onEvent: () => () => {}
  };
  const page = await renderWithApp(FriendCallHost, { route: APP_HOME });
  await installWebCallPortsForTest();
  getCallPorts().platform.desktop = { nativeVoice: bridge, nativeVoicePreference: 'on' };
  useSessionStore(page.pinia).setUser(self);
  const calls = useFriendCallStore(page.pinia);
  const socket = FakeWebSocket.latest();
  socket.open();
  socket.receive({ type: 'ready', payload: { userId: self.id } });
  await vi.waitFor(() => expect(calls.enabled).toBe(true));
  const joins = () => socket.sent.filter(({ type }) => type === 'call.voice.join');
  const replyToJoin = (id: string | undefined, local: string) => {
    socket.receive({
      type: 'room.snapshot',
      id,
      payload: {
        roomId,
        room: { roomId, avatarUrl: null, createdAt: 1, isStatic: false, name: '', peers: 2, relationship: 'member' },
        peers: [
          [local, self.id],
          [remote, peer.id]
        ].map(([id, accountUserId]) => ({
          id,
          accountUserId,
          avatarAccent: null,
          avatarColorKey: '',
          avatarUrl: null,
          serverMuted: false
        })),
        recentMessages: [],
        voiceActiveSince: now,
        mode: 'active',
        nativePrivateVoice: true
      }
    });
  };
  await calls.dial(peer.id);
  await vi.waitFor(() => expect(joins()).toHaveLength(1));
  replyToJoin(joins()[0]?.id, peerId);
  await vi.waitFor(() => expect(joins()).toHaveLength(2));
  expect(joins()[1]?.payload).toEqual({ callId, seatToken: fresh.seatToken });
  replyToJoin(joins()[1]?.id, fresh.peerId);
  await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce());
  expect(calls.voice?.callId).toBe(callId);
  expect(requests.calls.filter(({ url }) => url === actionPath)).toHaveLength(0);
  await calls.leave();
  const leaves = requests.calls.filter(({ url }) => url === actionPath);
  expect(leaves).toHaveLength(1);
  expect(leaves[0]?.body).toMatchObject({ action: 'leave', seatToken: fresh.seatToken });
  expect(joins()).toHaveLength(2);
  page.unmount();
});
