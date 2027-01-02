import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { installWebCallPortsForTest } from '../../../../apps/web/test/helpers/call-ports';
import { roomStatus } from '../../../../apps/web/test/fixtures/answers';
import { stubFetch } from '../../../../apps/web/test/fixtures/fetch';
import { FakeWebSocket } from '../../../../apps/web/test/fixtures/fake-websocket';
import { FakeMediaStream, FakeMediaStreamTrack } from '../../../../apps/web/test/helpers/fake-media';
import type { MicrophoneCapture } from '@voiceroom/call/engine/core/types';
import { createInitialRoomState } from '@voiceroom/call/engine/model/room-state';

// The browser side: one pending getUserMedia, and the media room it is published into.
const media = vi.hoisted(() => ({
  open: vi.fn<(isCurrent: () => boolean) => Promise<MicrophoneCapture>>(),
  connect: vi.fn<() => Promise<boolean>>()
}));
vi.mock('@voiceroom/call/engine/ui/toast', () => ({ showToast: vi.fn() }));
vi.mock('@voiceroom/call/engine/media/livekit-runtime', () => ({
  TRACK_SOURCE: { Microphone: 'microphone' },
  loadLiveKitClient: async () => ({ Track: { Source: { Microphone: 'microphone' } } })
}));
vi.mock('@voiceroom/call/engine/services/microphone-service', async (original) => ({
  ...(await original<object>()),
  openLocalMicrophone: media.open
}));
vi.mock('@voiceroom/call/engine/services/livekit-service', async (original) => ({
  ...(await original<object>()),
  connectLiveKitRoom: media.connect,
  disconnectLiveKitRoom: vi.fn(async () => {}),
  syncRemoteVideoVisibility: vi.fn()
}));
vi.mock('@voiceroom/call/engine/room/stats', async (original) => ({
  ...(await original<object>()),
  startPeerLatencyStats: vi.fn()
}));
vi.mock('@/shared/log', async (original) => ({ ...(await original<object>()), reportVoiceJoinOutcome: vi.fn() }));

const TIMED_OUT = 'Микрофон не ответил вовремя: вы в комнате без микрофона';
const WAITING = 'Разрешите доступ к микрофону: он включится сам';
const REFUSED = 'Нет доступа к микрофону: вы в комнате без микрофона';

class FakePermissionStatus extends EventTarget {
  constructor(public state: PermissionState) {
    super();
  }
  answer(state: PermissionState): void {
    this.state = state;
    this.dispatchEvent(new Event('change'));
  }
}

function pendingCapture() {
  const raw = new FakeMediaStreamTrack('join-raw', 'audio');
  const output = new FakeMediaStreamTrack('join-output', 'audio');
  raw.enabled = false;
  output.enabled = false;
  const capture: MicrophoneCapture = {
    barrier: true,
    mode: 'browser',
    processor: null,
    rawStream: new FakeMediaStream([raw]),
    stream: new FakeMediaStream([output])
  };
  return { capture, raw, output };
}

// One module instance for the file: partially mocked modules keep their first
// import of the room state, so resetting the registry would split it in two.
beforeEach(async () => {
  const { state } = await import('@voiceroom/call/engine/core/room-runtime.store');
  Object.assign(state, createInitialRoomState());
  vi.useFakeTimers();
  localStorage.clear();
  media.open.mockReset();
  media.connect.mockReset();
});

afterEach(async () => {
  const room = await import('@voiceroom/call/engine/room/room');
  room.leaveRoom();
  Reflect.deleteProperty(navigator, 'permissions');
  vi.useRealTimers();
});

/** Starts a join whose microphone request is still open; `permission: null` is a browser without the API. */
async function startJoin(permission: PermissionState | null, onMissingMicrophone?: () => void) {
  setActivePinia(createPinia());
  await installWebCallPortsForTest();
  vi.stubGlobal('WebSocket', FakeWebSocket);
  stubFetch({ '/api/rooms/abc123': { body: roomStatus({ roomId: 'abc123' }) } });
  const status = permission ? new FakePermissionStatus(permission) : null;
  if (status)
    Object.defineProperty(navigator, 'permissions', {
      value: { query: vi.fn(async () => status) },
      configurable: true
    });

  const room = await import('@voiceroom/call/engine/room/room');
  const controls = await import('@voiceroom/call/engine/ui/controls');
  const { state } = await import('@voiceroom/call/engine/core/room-runtime.store');
  const { showToast } = await import('@voiceroom/call/engine/ui/toast');
  vi.mocked(showToast).mockClear();

  const publication = { mute: vi.fn(async () => {}), unmute: vi.fn(async () => {}), track: null };
  const publishTrack = vi.fn(async () => publication);
  const livekitRoom = {
    localParticipant: {
      publishTrack,
      unpublishTrack: vi.fn(async () => {}),
      trackPublications: new Map<string, unknown>()
    },
    remoteParticipants: new Map<string, unknown>()
  };
  media.connect.mockImplementation(async () => {
    Object.assign(state, { livekitRoom });
    return true;
  });

  const { capture, raw, output } = pendingCapture();
  let answer: { allow: () => void; refuse: () => void } = { allow: () => {}, refuse: () => {} };
  media.open.mockImplementationOnce(
    (isCurrent) =>
      new Promise((resolve, reject) => {
        answer = {
          // The real capture pipeline rejects a result nobody wants any more.
          allow: () => (isCurrent() ? resolve(capture) : reject(new Error('Microphone action is stale'))),
          refuse: () => reject(new DOMException('Permission denied', 'NotAllowedError'))
        };
      })
  );

  Object.assign(state, { roomId: 'abc123', peerId: 'peer-1', sessionToken: 'session-1' });
  const joining = room.joinRoom(undefined, onMissingMicrophone);
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const joinWithoutAnswer = async () => {
    await pass(15_000);
    await joining;
  };
  const toasts = () => vi.mocked(showToast).mock.calls.map(([message]) => message);
  const allow = async () => {
    status?.answer('granted');
    answer.allow();
    await pass(0);
  };
  const refuse = async () => {
    status?.answer('denied');
    answer.refuse();
    await pass(0);
  };

  return {
    room,
    controls,
    state,
    status,
    capture,
    raw,
    output,
    publication,
    publishTrack,
    joining,
    joinWithoutAnswer,
    pass,
    toasts,
    allow,
    refuse
  };
}

test('an unanswered prompt joins without claiming a failure, and a late grant attaches the microphone', async () => {
  const call = await startJoin('prompt');
  await call.joinWithoutAnswer();
  await call.pass(15_000);

  expect(call.state.joined).toBe(true);
  expect(call.state.localStream).toBeNull();
  expect(call.toasts()).toContain(WAITING);
  expect(call.toasts()).not.toContain(TIMED_OUT);

  await call.allow();

  expect(call.publishTrack).toHaveBeenCalledOnce();
  expect(call.state.localStream).toBe(call.capture.stream);
  expect(call.state.microphoneMissing).toBe(false);
  expect(call.state.muted).toBe(false);
  expect(call.output.enabled).toBe(true);
  expect(call.publication.unmute).toHaveBeenCalled();
});

test('a grant that arrives while the room is still connecting attaches after the join', async () => {
  const call = await startJoin('prompt');
  let finishConnect: () => void = () => {};
  const connect = media.connect.getMockImplementation();
  media.connect.mockImplementation(
    () =>
      new Promise((resolve) => {
        finishConnect = () => void connect?.().then(resolve);
      })
  );
  await call.pass(15_000);
  await call.allow();
  expect(call.publishTrack).not.toHaveBeenCalled();

  finishConnect();
  await call.joining;
  await call.pass(0);

  expect(call.state.localStream).toBe(call.capture.stream);
  expect(call.state.muted).toBe(false);
});

test.each(['a mute', 'a switch to push-to-talk'])(
  '%s while waiting keeps the late microphone closed',
  async (choice) => {
    const call = await startJoin('prompt');
    await call.joinWithoutAnswer();
    if (choice === 'a mute') {
      call.controls.applyServerMicrophoneMute();
    } else {
      call.controls.setMicrophoneMode('push-to-talk');
    }
    await call.allow();

    expect(call.state.localStream).toBe(call.capture.stream);
    expect(call.state.muted).toBe(true);
    expect(call.output.enabled).toBe(false);
  }
);

test.each(['deafening', 'a server mute'])('nothing attaches after %s', async (reason) => {
  const call = await startJoin('prompt');
  await call.joinWithoutAnswer();
  if (reason === 'deafening') {
    call.controls.toggleOutputMute();
  } else {
    Object.assign(call.state.self ?? {}, { serverMuted: true });
  }
  await call.allow();

  expect(call.publishTrack).not.toHaveBeenCalled();
  expect(call.state.localStream).toBeNull();
});

test('a late refusal shows the refusal message', async () => {
  const call = await startJoin('prompt');
  await call.joinWithoutAnswer();
  await call.refuse();

  expect(call.toasts()).toContain(REFUSED);
  expect(call.state.microphoneMissing).toBe(true);
});

test('a friend call reports a missing microphone only once the answer is a refusal', async () => {
  const missing = vi.fn();
  const call = await startJoin('prompt', missing);
  await call.joinWithoutAnswer();
  expect(missing).not.toHaveBeenCalled();

  await call.refuse();

  expect(missing).toHaveBeenCalledOnce();
});

test('a grant after leaving the call is stopped and never published', async () => {
  const call = await startJoin('prompt');
  await call.joinWithoutAnswer();
  call.room.leaveRoom();
  await call.allow();

  expect(call.publishTrack).not.toHaveBeenCalled();
  expect(call.state.localStream).toBeNull();
});

test('a microphone that stays silent after the grant is reported and dropped', async () => {
  const call = await startJoin('prompt');
  await call.joinWithoutAnswer();
  call.status?.answer('granted');
  await call.pass(10_000);
  expect(call.toasts()).toContain(TIMED_OUT);

  await call.allow();

  expect(call.publishTrack).not.toHaveBeenCalled();
  expect(call.state.localStream).toBeNull();
});

test('without the permissions API the timeout is explained and a late capture still attaches', async () => {
  const call = await startJoin(null);
  await call.joinWithoutAnswer();
  expect(call.toasts()).toContain(TIMED_OUT);

  await call.allow();

  expect(call.state.localStream).toBe(call.capture.stream);
  expect(call.state.muted).toBe(false);
});

test('the microphone button during the wait points at the browser question', async () => {
  const call = await startJoin('prompt');
  await call.joinWithoutAnswer();
  const devices = await import('@voiceroom/call/engine/ui/devices');

  expect(await devices.attachMicrophoneOutcome()).toBe('busy');
  expect(call.toasts().filter((message) => message === WAITING)).toHaveLength(2);
});
