import { createPinia, setActivePinia } from 'pinia';
import { afterEach, expect, test, vi } from 'vitest';
import { markRaw } from 'vue';
import { Room, Track, LocalTrackPublication } from 'livekit-client';
import { TrackInfo } from '@livekit/protocol';
import { FakeMediaStream, FakeMediaStreamTrack } from '../../../../apps/web/test/helpers/fake-media';
import { fakeParticipant, fakePublication } from '../../../../apps/web/test/helpers/livekit-harness';
import type { NativeOwnerMediaApi } from '../../src/engine/services/native-owner-media';
import type {
  NativeOwnerCommands,
  NativeVoiceBridge,
  NativeVoiceEvent,
  OwnerMediaSnapshot
} from '../../src/engine/desktop-capabilities';
import type { CallRealtimeEvent, CallTransport, RunNativeHandoff } from '../../src/engine/transport';
import { nativeVoiceOwnerIdentity, nativeVoiceMediaIdentity } from '@voiceroom/shared/validation';
import { installWebCallPortsForTest } from '../../../../apps/web/test/helpers/call-ports';
import { lobbyRoom } from '../../../../apps/web/test/fixtures/answers';

vi.mock('../../src/engine/ui/toast', () => ({ showToast: vi.fn() }));
type PrivateBrowserFallback = (fresh?: { roomId: string; peerId: string; seatToken: string }) => Promise<boolean>;
const privateService = vi.hoisted(() => ({
  probeNativePrivateCall: vi.fn<() => Promise<object> | undefined>(),
  connectNativePrivateCall:
    vi.fn<
      (
        candidate: object,
        fallback: PrivateBrowserFallback,
        failed: () => void,
        run: RunNativeHandoff
      ) => Promise<boolean>
    >(),
  hasNativePrivateCall: vi.fn(() => false),
  playNativePrivateCue: vi.fn(() => false),
  privateMediaSources: { value: [] },
  togglePrivateMedia: vi.fn(),
  syncNativePrivateCall: vi.fn(),
  resetNativePrivateCall: vi.fn(),
  requirePrivateBrowserMedia: vi.fn()
}));
vi.mock('../../src/engine/services/native-private-call', () => privateService);

const generation = 'b'.repeat(32);
const leaseId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const roomId = 'test-room';
const peerId = 'self-peer';
const sessionToken = 'c'.repeat(32);
const member = { roomId, peerId, sessionToken, generation, version: 2 } as const;
const remote = 'remote-peer';
const mapped = nativeVoiceOwnerIdentity(remote, leaseId);
const micTrack = {
  sid: 'TR_voice',
  kind: 'audio',
  source: 'microphone',
  available: true,
  subscribed: true,
  muted: false
} as const;
const peer = (id: string) => ({
  id,
  name: id,
  accountUserId: id,
  avatarAccent: null,
  avatarColorKey: '',
  avatarUrl: null,
  serverMuted: false
});
const accept = async () => ({ ok: true as const });
function playoutSample(seconds: number, packetsReceived: number, decoded: number) {
  return {
    kind: 'stats',
    callId: leaseId,
    packetsReceived,
    concealmentEvents: 0,
    totalSamplesReceived: decoded,
    jitterBufferEmittedCount: decoded,
    jitterBufferDelaySeconds: seconds * 0.02,
    concealedSamples: 0,
    packetsLost: 0,
    rttSeconds: null,
    at: Date.now()
  } as const;
}

async function fixture() {
  privateService.probeNativePrivateCall.mockReset();
  privateService.connectNativePrivateCall.mockReset();
  privateService.resetNativePrivateCall.mockClear();
  vi.resetModules();
  vi.useFakeTimers();
  setActivePinia(createPinia());
  await installWebCallPortsForTest();
  const toast = vi.mocked((await import('../../src/engine/ui/toast')).showToast);
  toast.mockClear();
  const ports = (await import('../../src/engine/ports')).getCallPorts();
  vi.spyOn(ports.identity, 'current').mockReturnValue({ kind: 'account', profile: null });
  const media: OwnerMediaSnapshot = {
    generation,
    sequence: 1,
    peers: [
      { identity: mapped, speaking: true, tracks: [micTrack] },
      { identity: 'stranger', speaking: true, tracks: [{ ...micTrack, sid: 'TR_unseated' }] },
      { identity: remote, speaking: true, tracks: [{ ...micTrack, sid: 'TR_old' }] }
    ]
  };
  let emit = (_event: NativeVoiceEvent) => {};
  const bridge = {
    start: vi.fn(accept),
    startOwner: vi.fn<NativeOwnerCommands['startOwner']>(accept),
    stop: vi.fn(async () => {}),
    stopWithReason: vi.fn<NonNullable<NativeVoiceBridge['stopWithReason']>>(async () => {}),
    armOwner: vi.fn(accept),
    setOwnerProcessing: vi.fn<NativeOwnerCommands['setOwnerProcessing']>(accept),
    listOwnerInputs: vi.fn<NativeOwnerCommands['listOwnerInputs']>(async () => []),
    setOwnerMic: vi.fn<NativeOwnerCommands['setOwnerMic']>(accept),
    renewOwner: vi.fn<NativeOwnerCommands['renewOwner']>(accept),
    readOwnerMedia: vi.fn<NativeOwnerCommands['readOwnerMedia']>(async () => media),
    update: vi.fn<NativeVoiceBridge['update']>(accept),
    listOutputs: async () => [],
    getCapability: vi.fn<NativeVoiceBridge['getCapability']>(async () => ({
      available: true,
      protocol: { major: 1, minor: 3 },
      ownerVersion: 2,
      ownerAudio: { profile: 'webrtc-apm' }
    })),
    onEvent: (h: (e: NativeVoiceEvent) => void) => {
      emit = h;
      return () => {};
    }
  };
  ports.platform.desktop = { nativeVoicePreference: 'on', nativeVoice: bridge };
  const api = {
    admit: vi.fn<NonNullable<CallTransport['nativeOwner']>['admit']>(async ({ operationId }) => ({
      ok: true,
      version: 2,
      operationId,
      leaseId,
      generation,
      identity: nativeVoiceOwnerIdentity(peerId, leaseId),
      room: 'sfu-room',
      token: 'scoped',
      url: 'wss://voice.invalid',
      expiresAt: Date.now() + 60_000,
      ttlSeconds: 60
    })),
    lease: vi.fn<NonNullable<CallTransport['nativeOwner']>['lease']>(async () => ({
      ok: true,
      version: 2,
      leaseId,
      expiresAt: Date.now() + 60_000
    })),
    status: vi.fn<NonNullable<CallTransport['nativeOwner']>['status']>()
  };
  ports.transport.nativeOwner = api;
  let event = (_e: CallRealtimeEvent) => {};
  const join = vi.fn();
  const requestResync = vi.fn(() => true);
  const reportPoll = vi.fn<CallTransport['realtime']['reportPoll']>();
  const leave = vi.fn<CallTransport['realtime']['leave']>();
  let connection = { connected: true, epoch: 1 };
  let connectionChange: Parameters<CallTransport['realtime']['onStateChange']>[0] | undefined;
  ports.transport.realtime = {
    ...ports.transport.realtime,
    join,
    requestResync,
    ensureConnected: vi.fn(),
    isConnected: () => connection.connected,
    getConnectionEpoch: () => connection.epoch,
    onStateChange: (listener) => {
      connectionChange = listener;
      return () => {
        connectionChange = undefined;
      };
    },
    updatePeer: vi.fn(),
    reportPoll,
    leave,
    subscribeRoom: (_id, h) => {
      event = h;
      return () => {};
    }
  };
  vi.spyOn(ports.transport, 'roomStatus').mockResolvedValue(lobbyRoom({ roomId }));
  const room = await import('../../src/engine/room/room');
  const { state } = await import('../../src/engine/core/room-runtime.store');
  const controls = await import('../../src/engine/ui/controls');
  const owner = await import('../../src/engine/services/native-voice-owner');
  const browser = vi
    .spyOn(await import('../../src/engine/services/livekit-service'), 'connectLiveKitRoom')
    .mockResolvedValue(true);
  const devices = await import('../../src/engine/ui/devices');
  const capture = vi.spyOn(devices, 'acquireMicrophoneForJoin').mockResolvedValue(null);
  vi.spyOn(devices, 'refreshDevices').mockResolvedValue([]);
  browser.mockClear();
  capture.mockClear();
  ports.storage.write('voice-room:notification-volume', '0');
  Object.assign(state, {
    roomId,
    peerId,
    sessionToken,
    noiseMode: 'browser',
    gateThresholdDb: -100,
    microphoneVolume: 100,
    microphoneDeviceId: '',
    outputDeviceId: '',
    outputMuted: false
  });
  function snapshot(
    mode: 'active' | 'preview' = 'active',
    eligible = true,
    rosterPeerId = peerId,
    serverMuted = false,
    otherPeerIds: string[] = [],
    mixed = false,
    seatGeneration = generation
  ) {
    event({
      type: 'room.snapshot',
      payload: {
        roomId,
        room: lobbyRoom({ roomId }),
        recentMessages: [],
        voiceActiveSince: null,
        mode,
        peers: [{ ...peer(rosterPeerId), serverMuted }, peer(remote), ...otherPeerIds.map(peer)],
        nativeVoice: {
          version: 1,
          stage: 'receive',
          generation: seatGeneration,
          ...(eligible && { ownerV2: true }),
          ...(mixed && { mixedV1: true })
        },
        nativeVoiceOwners: { version: 2, mediaRevision: 0, revision: 1, owners: [{ identity: mapped, peerId: remote }] }
      }
    });
  }
  async function begin() {
    const joining = room.joinRoom();
    await vi.advanceTimersByTimeAsync(0);
    expect(join).toHaveBeenCalledOnce();
    return { joining };
  }
  async function start() {
    const { joining } = await begin();
    snapshot();
    await joining;
    expect(state.joined).toBe(true);
  }
  return {
    toast,
    state,
    room,
    api,
    bridge,
    owner,
    browser,
    capture,
    controls,
    begin,
    start,
    snapshot,
    join,
    requestResync,
    reportPoll,
    leave,
    ports,
    connectionState(connected: boolean, epoch: number) {
      connection = { connected, epoch };
      connectionChange?.(connected, epoch);
    },
    realtimeEvent: (message: CallRealtimeEvent) => event(message),
    event: (event: NativeVoiceEvent) => emit(event),
    emit: (snapshot: OwnerMediaSnapshot, callId = leaseId) => emit({ kind: 'owner-media', callId, ...snapshot })
  };
}
afterEach(async () => {
  (await import('../../src/engine/room/room')).leaveRoom();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('ordinary join waits for the personal seat, arms after activation, subscribes only mapped peers, and renews the same lease', async () => {
  const f = await fixture();
  const { joining } = await f.begin();
  f.snapshot('preview');
  await vi.advanceTimersByTimeAsync(0);
  expect(f.api.admit).not.toHaveBeenCalled();
  expect(f.capture).not.toHaveBeenCalled();
  f.snapshot();
  await joining;
  expect(f.api.admit).toHaveBeenCalledOnce();
  expect(f.api.admit.mock.calls[0]?.[0]).toMatchObject({
    ...member,
    previousLeaseId: null,
    target: 'native'
  });
  expect(f.bridge.startOwner).toHaveBeenCalledWith(
    expect.objectContaining({ callId: leaseId, leaseId, tracks: [], muted: true, room: 'sfu-room' })
  );
  expect(f.api.lease).toHaveBeenCalledWith('activate', { ...member, leaseId });
  expect(f.bridge.startOwner).toHaveBeenCalledBefore(f.api.lease);
  expect(f.api.lease).toHaveBeenCalledBefore(f.bridge.armOwner);
  expect(f.bridge.armOwner).toHaveBeenCalledBefore(f.bridge.setOwnerMic);
  expect(f.bridge.setOwnerMic).toHaveBeenLastCalledWith({
    callId: leaseId,
    leaseId,
    inputDeviceId: null,
    enabled: true
  });
  expect(f.bridge.update).toHaveBeenLastCalledWith(expect.objectContaining({ tracks: ['TR_voice'] }));
  expect(f.state.peers.get(remote)?.speaking).toBe(true);
  for (let second = 0; second < 20; second++) {
    f.event(playoutSample(second, second * 50, second * 48_000));
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(f.api.lease).toHaveBeenLastCalledWith('renew', { ...member, leaseId });
  expect(f.bridge.renewOwner).toHaveBeenCalledOnce();
  expect(f.browser).not.toHaveBeenCalled();
  expect(f.capture).not.toHaveBeenCalled();
  f.room.leaveRoom();
  expect(f.bridge.stop).toHaveBeenCalledWith({ callId: leaseId });
});

test('real room polls report playout only from the armed lease and drop it at handover', async () => {
  const f = await fixture();
  await f.start();
  await vi.advanceTimersByTimeAsync(0);
  const sample = {
    kind: 'stats',
    callId: leaseId,
    jitterBufferDelaySeconds: 1,
    jitterBufferEmittedCount: 1000,
    concealedSamples: 3,
    silentConcealedSamples: 0,
    concealmentEvents: 1,
    packetsLost: 0,
    rttSeconds: null,
    at: 1
  } as const;
  f.event(sample);
  f.event({ ...sample, callId: 'other-session', concealedSamples: 85, concealmentEvents: 17, at: 2 });
  f.event({
    ...sample,
    jitterBufferDelaySeconds: 3,
    jitterBufferEmittedCount: 2000,
    concealedSamples: 10,
    concealmentEvents: 3,
    at: 3
  });
  const { PEER_LATENCY_INTERVAL_MS } = await import('../../src/engine/core/config');
  await vi.advanceTimersByTimeAsync(PEER_LATENCY_INTERVAL_MS);
  expect(f.reportPoll).toHaveBeenLastCalledWith(
    expect.objectContaining({
      receiveEngine: 'native',
      nativeHeard: { playedSamples: 1_000, concealedSamples: 7, gaps: 2 }
    })
  );
  await f.owner.requireBrowserMedia();
  f.event({ ...sample, at: 4 });
  await vi.advanceTimersByTimeAsync(PEER_LATENCY_INTERVAL_MS);
  expect(f.reportPoll).toHaveBeenLastCalledWith(
    expect.objectContaining({
      receiveEngine: 'browser',
      diagnostics: { version: 1, elapsedMs: null, continuity: 'engine-switch' }
    })
  );
});

test('a helper subscribing again holds the playout watch, within a bound', async () => {
  const f = await fixture();
  await f.start();
  f.emit({ generation, sequence: 2, peers: [{ identity: mapped, speaking: true, tracks: [micTrack] }] });
  async function run(from: number, seconds: number, recoveringTracks: number) {
    for (let second = from; second < from + seconds; second++) {
      f.event({ ...playoutSample(second, 0, 0), recoveringTracks });
      await vi.advanceTimersByTimeAsync(1000);
    }
  }
  await run(0, 9, 1);
  expect(f.bridge.stopWithReason).not.toHaveBeenCalled();
  await run(9, 10, 1);
  expect(f.bridge.stopWithReason).toHaveBeenCalledWith({ callId: leaseId, reason: 'stats_stalled' });
});

test.each(['missing', 'decoder', 'speaking'] as const)(
  'unhealthy native playout %s fences the seat before Chromium returns',
  async (mode) => {
    const f = await fixture();
    await f.start();
    let proveFence = () => {};
    f.api.lease.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          proveFence = () => resolve({ ok: true, version: 2, leaseId, expiresAt: Date.now() });
        })
    );
    f.emit({
      generation,
      sequence: 2,
      peers: [{ identity: mapped, speaking: mode === 'speaking', tracks: [micTrack] }]
    });
    for (let second = 0; second < 7; second++) {
      if (mode !== 'missing') f.event(playoutSample(second, mode === 'decoder' ? second * 50 : 0, 0));
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(f.api.lease).toHaveBeenLastCalledWith('legacy', { ...member, leaseId });
    expect(f.capture).not.toHaveBeenCalled();
    expect(f.browser).not.toHaveBeenCalled();
    expect(f.bridge.stopWithReason).toHaveBeenCalledWith({ callId: leaseId, reason: 'stats_stalled' });
    proveFence();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.bridge.stopWithReason).toHaveBeenCalledBefore(f.capture);
    expect(f.browser).toHaveBeenCalledOnce();
  }
);

test.each(['dtx', 'muted', 'deafened'] as const)(
  'quiet or unselected playback %s keeps its native lease',
  async (mode) => {
    const f = await fixture();
    await f.start();
    f.emit({
      generation,
      sequence: 2,
      peers: [{ identity: mapped, speaking: false, tracks: [{ ...micTrack, muted: mode === 'muted' }] }]
    });
    if (mode === 'deafened') f.controls.toggleOutputMute();
    for (let second = 0; second < 10; second++) {
      if (mode === 'dtx') f.event(playoutSample(second, second * 2, 0));
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(f.api.lease).not.toHaveBeenCalledWith('legacy', expect.anything());
    expect(f.browser).not.toHaveBeenCalled();
  }
);

test('the aggregate DTX packets of a quiet group do not trigger a handover', async () => {
  const f = await fixture();
  await f.start();
  const ids = Array.from({ length: 24 }, (_, index) => 'quiet-' + index.toString());
  f.snapshot('active', true, peerId, false, ids);
  f.emit({
    generation,
    sequence: 2,
    peers: ids.map((id) => ({ identity: id, speaking: false, tracks: [{ ...micTrack, sid: 'TR_' + id }] }))
  });
  expect(f.bridge.update.mock.lastCall?.[0].tracks).toHaveLength(24);
  for (let second = 0; second < 8; second++) {
    f.event(playoutSample(second, second * 24 * 4, 0));
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(f.browser).not.toHaveBeenCalled();
  expect(f.bridge.stopWithReason).not.toHaveBeenCalled();
});

test('PTT starts closed, presses and releases control physical capture and deafen keeps it closed', async () => {
  const f = await fixture();
  f.state.microphoneMode = 'push-to-talk';
  await f.start();
  expect(f.bridge.setOwnerMic.mock.lastCall?.[0].enabled).toBe(false);
  expect(f.controls.beginPushToTalk()).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(f.bridge.setOwnerMic.mock.lastCall?.[0].enabled).toBe(true);
  f.controls.endPushToTalk({ immediate: true });
  await vi.advanceTimersByTimeAsync(0);
  expect(f.bridge.setOwnerMic.mock.lastCall?.[0].enabled).toBe(false);
  f.controls.toggleOutputMute();
  expect(f.controls.beginPushToTalk()).toBe(false);
  expect(f.capture).not.toHaveBeenCalled();
});

test('a released global press does not reopen room-owner capture and the next press has its own consent', async () => {
  const f = await fixture();
  f.state.microphoneMode = 'push-to-talk';
  await f.start();
  f.bridge.setOwnerMic.mockClear();
  f.bridge.setOwnerMic.mockResolvedValueOnce({ ok: true, pttReleased: true });

  expect(f.controls.beginPushToTalk(11)).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(f.bridge.setOwnerMic).toHaveBeenCalledOnce();
  expect(f.bridge.setOwnerMic).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: true, pressId: 11 }));
  expect(f.bridge.stopWithReason).not.toHaveBeenCalled();

  f.controls.endPushToTalk({ pressId: 11 });
  expect(f.controls.beginPushToTalk(12)).toBe(true);
  f.controls.endPushToTalk({ immediate: true, pressId: 11 });
  await vi.advanceTimersByTimeAsync(250);
  expect(f.bridge.setOwnerMic).toHaveBeenCalledTimes(2);
  expect(f.bridge.setOwnerMic).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: true, pressId: 12 }));
  expect(f.state.pushToTalkActive).toBe(true);
});

test('sequence gap reads a fresh full snapshot and waits for the legacy fence before browser acquisition', async () => {
  const f = await fixture();
  await f.start();
  const browserPeer = 'browser-peer';
  f.snapshot('active', true, peerId, false, [browserPeer]);
  const mixed: OwnerMediaSnapshot = {
    generation,
    sequence: 5,
    peers: [{ identity: browserPeer, speaking: false, tracks: [{ ...micTrack, kind: 'video', source: 'camera' }] }]
  };
  let fence = () => {};
  f.api.lease.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        fence = () => resolve({ ok: true, version: 2, leaseId, expiresAt: Date.now() });
      })
  );
  f.bridge.readOwnerMedia.mockResolvedValueOnce(mixed);
  f.emit({ ...mixed, generation: 'stale' });
  f.emit(mixed, 'retired-call');
  expect(f.bridge.readOwnerMedia).toHaveBeenCalledTimes(1);
  f.emit({ ...mixed, sequence: 4 });
  await vi.advanceTimersByTimeAsync(0);
  expect(f.api.lease).toHaveBeenLastCalledWith('legacy', { ...member, leaseId });
  expect(f.bridge.stop).toHaveBeenCalledOnce();
  expect(f.capture).not.toHaveBeenCalled();
  f.controls.toggleMicrophoneMuted();
  fence();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.browser).toHaveBeenCalledOnce();
  expect(f.state.muted).toBe(true);
});

test('a late arm receipt after leave cannot enable either microphone', async () => {
  const f = await fixture();
  let release = () => {};
  f.bridge.armOwner.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve({ ok: true });
      })
  );
  const { joining } = await f.begin();
  f.snapshot();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.bridge.armOwner).toHaveBeenCalledOnce();
  f.room.leaveRoom();
  release();
  await joining;
  expect(f.bridge.setOwnerMic).not.toHaveBeenCalled();
  expect(f.capture).not.toHaveBeenCalled();
});

test('a lost admission response can fence only the operation identified by authenticated status', async () => {
  const f = await fixture();
  f.api.admit.mockRejectedValueOnce(Error('lost'));
  f.api.status.mockImplementationOnce(async () => ({
    ok: true,
    version: 2,
    phase: 'ready',
    leaseId,
    operationId: f.api.admit.mock.calls[0]?.[0].operationId ?? null
  }));
  await f.start();
  expect(f.api.status).toHaveBeenCalledWith(member);
  expect(f.api.lease).toHaveBeenCalledWith('legacy', { ...member, leaseId });
  expect(f.bridge.startOwner).not.toHaveBeenCalled();
  expect(f.browser).toHaveBeenCalledOnce();
});

test('unresolved cutoff never opens the browser or a second microphone', async () => {
  const f = await fixture();
  await f.start();
  f.api.lease.mockRejectedValue(Error('unconfirmed'));
  f.api.status.mockResolvedValue({ ok: true, version: 2, phase: 'active', leaseId, operationId: crypto.randomUUID() });
  expect(await f.owner.requireBrowserMedia()).toBe(false);
  expect(f.capture).not.toHaveBeenCalled();
  expect(f.browser).not.toHaveBeenCalled();
  expect(f.state.voiceRecoveryFailed).toBe(true);
});

test.each(['apm', 'noise', 'gain', 'input', 'output', 'cues'] as const)(
  'an unsupported %s on a second seat keeps the existing remote native owner',
  async (profile) => {
    const f = await fixture();
    if (profile === 'apm')
      f.bridge.getCapability.mockResolvedValue({ available: true, protocol: { major: 1, minor: 3 }, ownerVersion: 2 });
    if (profile === 'noise') f.state.noiseMode = 'rnnoise';
    if (profile === 'gain') f.state.microphoneVolume = 150;
    if (profile === 'input') f.state.microphoneDeviceId = 'browser-id';
    if (profile === 'output') f.state.outputDeviceId = 'browser-id';
    if (profile === 'cues') f.ports.storage.write('voice-room:notification-volume', '100');
    await f.start();
    expect(f.bridge.setOwnerMic).not.toHaveBeenCalled();
    expect(f.api.admit).not.toHaveBeenCalled();
    expect(f.api.lease).not.toHaveBeenCalled();
    const { mediaOwnerIdentity } = await import('../../src/engine/core/media-owners');
    expect(mediaOwnerIdentity(remote)).toBe(mapped);
    expect(f.browser).toHaveBeenCalledOnce();
  }
);

type MicReply = Awaited<ReturnType<NativeOwnerCommands['setOwnerMic']>>;
type ProcessingReply = Awaited<ReturnType<NativeOwnerCommands['setOwnerProcessing']>>;
/** What the shell answers to an open that a later command overtook. */
const overtaken = { ok: false, code: 'session-stopped' } as const;

/** Holds every microphone command from here on until the test answers it. */
function holdMic(f: Awaited<ReturnType<typeof fixture>>) {
  const sent: Array<{ enabled: boolean; answer: (reply?: MicReply) => Promise<unknown> }> = [];
  f.bridge.setOwnerMic.mockClear();
  f.bridge.setOwnerMic.mockImplementation(
    ({ enabled }) =>
      new Promise((resolve) => {
        sent.push({
          enabled,
          answer: (reply = { ok: true }) => {
            resolve(reply);
            return vi.advanceTimersByTimeAsync(0);
          }
        });
      })
  );
  const at = (index: number) => {
    const command = sent[index];
    if (!command) throw Error(`no microphone command ${index.toString()}`);
    return command;
  };
  return { at, enabled: () => sent.map((command) => command.enabled) };
}

function holdProcessing(f: Awaited<ReturnType<typeof fixture>>) {
  const sent: Array<{ gain: number; answer: (reply?: ProcessingReply) => Promise<unknown> }> = [];
  f.bridge.setOwnerProcessing.mockClear();
  f.bridge.setOwnerProcessing.mockImplementation(
    ({ gain }) =>
      new Promise((resolve) => {
        sent.push({
          gain,
          answer: (reply = { ok: true }) => {
            resolve(reply);
            return vi.advanceTimersByTimeAsync(0);
          }
        });
      })
  );
  const at = (index: number) => {
    const command = sent[index];
    if (!command) throw Error(`no processing command ${index.toString()}`);
    return command;
  };
  return { at, gains: () => sent.map((command) => command.gain) };
}

/** The helper reports a loud local voice; returns what the call shows of it. */
async function localVoice(f: Awaited<ReturnType<typeof fixture>>, sequence: number) {
  f.emit({ generation, sequence, peers: [], localSpeaking: true, localLevel: 0.1 });
  const ui = (await import('../../src/engine/core/room-device-ui.store')).useRoomDeviceUiStore();
  return { speaking: !!f.state.self?.speaking, level: ui.micLevelDb };
}
const shownClosed = { speaking: false, level: -100 };
const shownOpen = { speaking: true, level: -20 };

function expectNative(f: Awaited<ReturnType<typeof fixture>>) {
  expect(f.bridge.stopWithReason).not.toHaveBeenCalled();
  expect(f.bridge.stop).not.toHaveBeenCalled();
  expect(f.browser).not.toHaveBeenCalled();
}

const replyOrders = ['in order', 'close first'] as const;
/** Answers an open and the close that overtook it, in either order. */
async function answerClosed(mic: ReturnType<typeof holdMic>, order: (typeof replyOrders)[number], from = 0) {
  const answers = [() => mic.at(from).answer(overtaken), () => mic.at(from + 1).answer()];
  if (order === 'close first') answers.reverse();
  for (const answer of answers) await answer();
}

test.each(replyOrders)('a PTT tap during a pending enable closes at once and stays native (%s)', async (order) => {
  const f = await fixture();
  f.state.microphoneMode = 'push-to-talk';
  await f.start();
  const mic = holdMic(f);
  expect(f.controls.beginPushToTalk()).toBe(true);
  f.controls.endPushToTalk({ immediate: true });
  expect(mic.enabled()).toEqual([true, false]);
  expect(await localVoice(f, 2)).toEqual(shownClosed);
  await answerClosed(mic, order);
  expect(mic.enabled()).toEqual([true, false]);
  expect(await localVoice(f, 3)).toEqual(shownClosed);
  expectNative(f);
});

test.each(replyOrders)('repeated PTT taps coalesce and the last press is what opens (%s)', async (order) => {
  const f = await fixture();
  f.state.microphoneMode = 'push-to-talk';
  await f.start();
  const mic = holdMic(f);
  for (let press = 1; press <= 3; press++) {
    f.controls.beginPushToTalk(press);
    f.controls.endPushToTalk({ immediate: true, pressId: press });
  }
  f.controls.beginPushToTalk(4);
  expect(mic.enabled()).toEqual([true, false]);
  await answerClosed(mic, order);
  expect(mic.enabled()).toEqual([true, false, true]);
  expect(f.bridge.setOwnerMic.mock.lastCall?.[0]).toMatchObject({ enabled: true, pressId: 4 });
  expect(await localVoice(f, 2)).toEqual(shownClosed);
  await mic.at(2).answer();
  expect(await localVoice(f, 3)).toEqual(shownOpen);
  f.controls.endPushToTalk({ immediate: true, pressId: 4 });
  expect(mic.enabled()).toEqual([true, false, true, false]);
  expect(await localVoice(f, 4)).toEqual(shownClosed);
  await mic.at(3).answer();
  expectNative(f);
});

test('a press the shell saw released is not reopened while it is still held in the page', async () => {
  const f = await fixture();
  f.state.microphoneMode = 'push-to-talk';
  await f.start();
  const mic = holdMic(f);
  f.controls.beginPushToTalk(1);
  await mic.at(0).answer();
  // The next press arrives within the release hold, so capture is still open.
  f.controls.endPushToTalk({ pressId: 1 });
  f.controls.beginPushToTalk(2);
  await mic.at(1).answer({ ok: true, pttReleased: true });
  expect(mic.enabled()).toEqual([true, true, false]);
  expect(await localVoice(f, 2)).toEqual(shownClosed);
  await mic.at(2).answer();
  expect(mic.enabled()).toEqual([true, true, false]);
  expectNative(f);
});

test.each(replyOrders)('unmute then mute sends the close before the open is answered (%s)', async (order) => {
  const f = await fixture();
  f.state.muted = true;
  await f.start();
  const mic = holdMic(f);
  f.controls.toggleMicrophoneMuted();
  f.controls.toggleMicrophoneMuted();
  expect(mic.enabled()).toEqual([true, false]);
  expect(await localVoice(f, 2)).toEqual(shownClosed);
  await answerClosed(mic, order);
  expect(mic.enabled()).toEqual([true, false]);
  expect(f.state.muted).toBe(true);
  expectNative(f);
});

test.each(replyOrders)('off, on, off, on ends open with one command pair in flight (%s)', async (order) => {
  const f = await fixture();
  await f.start();
  const mic = holdMic(f);
  f.controls.toggleMicrophoneMuted();
  await mic.at(0).answer();
  f.controls.toggleMicrophoneMuted();
  for (let toggle = 0; toggle < 5; toggle++) f.controls.toggleMicrophoneMuted();
  // on, off; the later moves wait for the close to be confirmed
  expect(mic.enabled()).toEqual([false, true, false]);
  f.controls.toggleMicrophoneMuted();
  await answerClosed(mic, order, 1);
  expect(f.state.muted).toBe(false);
  expect(mic.enabled()).toEqual([false, true, false, true]);
  await mic.at(3).answer();
  expect(await localVoice(f, 2)).toEqual(shownOpen);
  expectNative(f);
});

test.each(['deafen', 'server mute'] as const)('%s during a pending enable closes and stays native', async (act) => {
  for (const order of replyOrders) {
    const f = await fixture();
    f.state.muted = true;
    await f.start();
    const mic = holdMic(f);
    f.controls.toggleMicrophoneMuted();
    if (act === 'deafen') f.controls.toggleOutputMute();
    else f.snapshot('active', true, peerId, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(mic.enabled()).toEqual([true, false]);
    await answerClosed(mic, order);
    expect(mic.enabled()).toEqual([true, false]);
    expect(f.state.muted).toBe(true);
    expect(await localVoice(f, 2)).toEqual(shownClosed);
    expectNative(f);
    f.room.leaveRoom();
  }
});

test('a slider drag on a live microphone applies in place with one command in flight', async () => {
  const f = await fixture();
  await f.start();
  const mic = holdMic(f);
  const settings = holdProcessing(f);
  for (const volume of [90, 80, 70]) f.state.microphoneVolume = volume;
  expect(settings.gains()).toEqual([0.9]);
  expect(await localVoice(f, 2)).toEqual(shownOpen);
  await settings.at(0).answer();
  expect(settings.gains()).toEqual([0.9, 0.7]);
  await settings.at(1).answer();
  expect(settings.gains()).toEqual([0.9, 0.7]);
  expect(mic.enabled()).toEqual([]);
  expectNative(f);
});

test('a slider drag during a pending enable neither closes it nor leaves native', async () => {
  const f = await fixture();
  f.state.muted = true;
  await f.start();
  const mic = holdMic(f);
  const settings = holdProcessing(f);
  f.controls.toggleMicrophoneMuted();
  f.state.microphoneVolume = 60;
  f.state.microphoneVolume = 40;
  expect(mic.enabled()).toEqual([true]);
  await mic.at(0).answer();
  await settings.at(0).answer();
  await settings.at(1).answer();
  expect(settings.gains()).toEqual([0.6, 0.4]);
  expect(mic.enabled()).toEqual([true]);
  expect(await localVoice(f, 2)).toEqual(shownOpen);
  expectNative(f);
});

test('a release is not held back by a settings command, and the next open waits for the latest settings', async () => {
  const f = await fixture();
  await f.start();
  const mic = holdMic(f);
  const settings = holdProcessing(f);
  f.state.microphoneVolume = 90;
  f.controls.toggleMicrophoneMuted();
  expect(mic.enabled()).toEqual([false]);
  await mic.at(0).answer();
  f.state.microphoneVolume = 30;
  f.controls.toggleMicrophoneMuted();
  await settings.at(0).answer();
  expect(mic.enabled()).toEqual([false]);
  await settings.at(1).answer();
  expect(settings.gains()).toEqual([0.9, 0.3]);
  expect(mic.enabled()).toEqual([false, true]);
  await mic.at(1).answer();
  expectNative(f);
});

test.each(['refused', 'rejected', 'unanswered'] as const)(
  'a %s close hard-mutes and falls back as an unconfirmed close',
  async (failure) => {
    const f = await fixture();
    f.state.muted = true;
    await f.start();
    const mic = holdMic(f);
    f.controls.toggleMicrophoneMuted();
    await mic.at(0).answer();
    if (failure === 'rejected') f.bridge.setOwnerMic.mockRejectedValueOnce(Error('stale-call'));
    f.controls.toggleMicrophoneMuted();
    if (failure === 'refused') await mic.at(1).answer({ ok: false, code: 'device-probe-timeout' });
    if (failure === 'unanswered') {
      await vi.advanceTimersByTimeAsync(2_999);
      expect(f.bridge.stopWithReason).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(f.bridge.stopWithReason).toHaveBeenCalledExactlyOnceWith({ callId: leaseId, reason: 'capture_interrupted' });
    expect(f.state.muted).toBe(true);
    expect(f.browser).toHaveBeenCalledOnce();
    expect(f.capture).not.toHaveBeenCalled();
    expect(await report()).toMatchObject({ fallback: 'update_failed', cause: 'capture_interrupted' });
  }
);

test('an overtaken open that failed for its own reason is still a capture failure', async () => {
  const f = await fixture();
  f.state.muted = true;
  await f.start();
  const mic = holdMic(f);
  f.controls.toggleMicrophoneMuted();
  f.controls.toggleMicrophoneMuted();
  await mic.at(0).answer({ ok: false, code: 'input-unavailable' });
  expect(f.browser).toHaveBeenCalledOnce();
  expect(await report()).toMatchObject({ cause: 'capture_failed', code: 'input-unavailable' });
});

test('a late native enable cannot reopen capture after PTT release during handover', async () => {
  const f = await fixture();
  f.state.microphoneMode = 'push-to-talk';
  await f.start();
  const mic = holdMic(f);
  expect(f.controls.beginPushToTalk()).toBe(true);
  f.controls.endPushToTalk({ immediate: true });
  const handover = f.owner.requireBrowserMedia();
  await mic.at(0).answer();
  expect(await handover).toBe(true);
  await mic.at(1).answer();
  expect(f.browser).toHaveBeenCalledOnce();
  expect(f.state.pushToTalkActive).toBe(false);
  expect(f.capture).not.toHaveBeenCalled();
  expect(mic.enabled()).toEqual([true, false]);
});

test('refused unmute restores Chromium hard-muted', async () => {
  const f = await fixture();
  f.state.muted = true;
  await f.start();
  f.bridge.setOwnerMic.mockResolvedValueOnce({ ok: false, code: 'device-lost' });
  f.controls.toggleMicrophoneMuted();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.state.muted).toBe(true);
  expect(f.browser).toHaveBeenCalledOnce();
});

test('server mute closes an active helper and lifting moderation requires a fresh unmute', async () => {
  const f = await fixture();
  await f.start();
  if (!f.state.self) throw Error('missing seat');
  f.state.self.serverMuted = true;
  await vi.advanceTimersByTimeAsync(0);
  expect(f.state.muted).toBe(true);
  expect(f.bridge.setOwnerMic.mock.lastCall?.[0].enabled).toBe(false);
  f.state.self.serverMuted = false;
  expect(f.bridge.setOwnerMic.mock.lastCall?.[0].enabled).toBe(false);
});

test('unconfirmed helper teardown keeps Chromium closed after an acknowledged server fence', async () => {
  const f = await fixture();
  await f.start();
  f.bridge.stop.mockRejectedValueOnce(Error('stop-timeout'));
  expect(await f.owner.requireBrowserMedia()).toBe(false);
  expect(f.api.lease).toHaveBeenLastCalledWith('legacy', { ...member, leaseId });
  expect(f.capture).not.toHaveBeenCalled();
  expect(f.browser).not.toHaveBeenCalled();
});

test('a server mute received and lifted during a held legacy fence latches browser capture closed', async () => {
  const f = await fixture();
  await f.start();
  const mutedAtBrowserConnect: boolean[] = [];
  f.browser.mockImplementationOnce(async () => {
    mutedAtBrowserConnect.push(f.state.muted);
    return true;
  });
  let release = () => {};
  f.api.lease.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve({ ok: true, version: 2, leaseId, expiresAt: Date.now() });
      })
  );
  const handover = f.owner.requireBrowserMedia();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.api.lease).toHaveBeenLastCalledWith('legacy', { ...member, leaseId });
  f.snapshot('active', true, peerId, true);
  f.snapshot('active', true, peerId, false);
  await vi.advanceTimersByTimeAsync(0);
  expect(f.browser).not.toHaveBeenCalled();
  release();
  expect(await handover).toBe(true);
  expect(f.browser).toHaveBeenCalledOnce();
  expect(mutedAtBrowserConnect).toEqual([true]);
  expect(f.state.self?.serverMuted).toBe(false);
  expect(f.state.muted).toBe(true);
  expect(f.state.pushToTalkActive).toBe(false);
});

test('an active personal seat without the new server bit uses ordinary admission', async () => {
  const f = await fixture();
  const { joining } = await f.begin();
  f.snapshot('active', false);
  await joining;
  expect(f.capture).toHaveBeenCalledOnce();
  expect(f.browser).toHaveBeenCalledOnce();
  expect(f.api.admit).not.toHaveBeenCalled();
});

const multiModeCapability = {
  available: true,
  protocol: { major: 1, minor: 3 },
  ownerVersion: 2,
  ownerAudio: { profile: 'webrtc-apm', noiseModes: ['browser', 'off', 'rnnoise'] }
} as const;

test('a shell advertising maxGain 2 acknowledges 200 percent before opening its microphone', async () => {
  const f = await fixture();
  f.bridge.getCapability.mockResolvedValue({
    ...multiModeCapability,
    ownerAudio: { ...multiModeCapability.ownerAudio, maxGain: 2 }
  });
  f.state.microphoneVolume = 200;
  await f.start();
  expect(f.bridge.setOwnerProcessing).toHaveBeenCalledExactlyOnceWith({
    callId: leaseId,
    leaseId,
    gain: 2,
    gateThreshold: 0,
    noiseMode: 'browser'
  });
  expect(f.bridge.setOwnerProcessing).toHaveBeenCalledBefore(f.bridge.setOwnerMic);
  expect(f.browser).not.toHaveBeenCalled();
});

test.each([
  ['auto', 'rnnoise'],
  ['rnnoise', 'rnnoise'],
  ['off', 'off'],
  ['browser', 'browser']
] as const)('configures %s as %s before arm and preserves it when gain changes', async (preference, noiseMode) => {
  const f = await fixture();
  f.bridge.getCapability.mockResolvedValue(multiModeCapability);
  f.state.noiseMode = preference;
  await f.start();
  const expected = { callId: leaseId, leaseId, noiseMode, gateThreshold: 0 };
  expect(f.bridge.setOwnerProcessing).toHaveBeenCalledExactlyOnceWith({ ...expected, gain: 1 });
  expect(f.bridge.setOwnerProcessing).toHaveBeenCalledBefore(f.bridge.armOwner);
  expect(f.bridge.armOwner).toHaveBeenCalledBefore(f.bridge.setOwnerMic);
  f.state.microphoneVolume = 40;
  await vi.advanceTimersByTimeAsync(0);
  expect(f.bridge.setOwnerProcessing).toHaveBeenLastCalledWith({ ...expected, gain: 0.4 });
  expect(f.browser).not.toHaveBeenCalled();
});

test('Auto uses browser suppression when relief was selected before the owner seat arrived', async () => {
  const f = await fixture();
  f.bridge.getCapability.mockResolvedValue(multiModeCapability);
  f.state.noiseMode = 'auto';
  const { joining } = await f.begin();
  f.state.autoNoiseRelieved = true;
  f.snapshot();
  await joining;
  expect(f.bridge.setOwnerProcessing).toHaveBeenCalledExactlyOnceWith({
    callId: leaseId,
    leaseId,
    noiseMode: 'browser',
    gateThreshold: 0,
    gain: 1
  });
  expect(f.bridge.setOwnerProcessing).toHaveBeenCalledBefore(f.bridge.armOwner);
});

test.each(['automatic relief', 'manual mode change'] as const)(
  '%s of an armed input waits for the browser fence',
  async (change) => {
    const f = await fixture();
    f.bridge.getCapability.mockResolvedValue(multiModeCapability);
    f.state.noiseMode = 'auto';
    await f.start();
    let release = () => {};
    f.api.lease.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true, version: 2, leaseId, expiresAt: Date.now() });
        })
    );
    if (change === 'automatic relief') f.state.autoNoiseRelieved = true;
    else {
      const devices = await import('../../src/engine/ui/devices');
      await devices.switchNoiseMode('off');
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(f.api.lease).toHaveBeenLastCalledWith('legacy', { ...member, leaseId });
    expect(f.bridge.stop).toHaveBeenCalledOnce();
    expect(f.bridge.setOwnerProcessing).toHaveBeenCalledTimes(1);
    expect(f.capture).not.toHaveBeenCalled();
    expect(f.browser).not.toHaveBeenCalled();
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.browser).toHaveBeenCalledOnce();
  }
);

test('processing and the uniquely mapped physical input are acknowledged before capture', async () => {
  const f = await fixture();
  f.state.microphoneDeviceId = 'chromium-private-id';
  vi.stubGlobal('navigator', {
    mediaDevices: {
      enumerateDevices: async () => [{ kind: 'audioinput', deviceId: 'chromium-private-id', label: ' Microphone A ' }]
    }
  });
  f.bridge.listOwnerInputs.mockResolvedValue([{ id: 'wasapi-endpoint', name: 'Microphone A', isDefault: false }]);
  f.state.microphoneVolume = 10;
  f.state.gateThresholdDb = -40;
  await f.start();
  expect(f.bridge.setOwnerProcessing).toHaveBeenCalledWith({
    callId: leaseId,
    leaseId,
    gain: 0.1,
    gateThreshold: 0.01
  });
  expect(f.bridge.setOwnerProcessing).toHaveBeenCalledBefore(f.bridge.setOwnerMic);
  expect(f.bridge.setOwnerMic).toHaveBeenLastCalledWith({
    callId: leaseId,
    leaseId,
    enabled: true,
    inputDeviceId: 'wasapi-endpoint'
  });
  f.controls.setMicrophoneMode('push-to-talk');
  await vi.advanceTimersByTimeAsync(0);
  expect(f.bridge.setOwnerProcessing).toHaveBeenLastCalledWith({
    callId: leaseId,
    leaseId,
    gain: 0.1,
    gateThreshold: 0
  });
  expect(f.bridge.setOwnerMic.mock.lastCall?.[0].enabled).toBe(false);
});

test('duplicate native device names cannot silently open the default microphone', async () => {
  const f = await fixture();
  f.state.microphoneDeviceId = 'selected';
  vi.stubGlobal('navigator', {
    mediaDevices: { enumerateDevices: async () => [{ kind: 'audioinput', deviceId: 'selected', label: 'USB Audio' }] }
  });
  f.bridge.listOwnerInputs.mockResolvedValue([
    { name: 'USB Audio', id: 'a', isDefault: false },
    { name: 'USB Audio', id: 'b', isDefault: true }
  ]);
  await f.start();
  expect(f.bridge.setOwnerMic).not.toHaveBeenCalled();
  expect(f.api.lease).toHaveBeenCalledWith('legacy', { ...member, leaseId });
  expect(f.browser).toHaveBeenCalledOnce();
});

test.each([true, false])('a new encrypted call waits for the previous helper stop receipt (%s)', async (stopped) => {
  const f = await fixture();
  await f.start();
  let finish = () => {};
  f.bridge.stop.mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        finish = () => (stopped ? resolve() : reject(Error('unconfirmed')));
      })
  );
  f.room.leaveRoom();
  f.state.callId = 'private-call';
  const next = f.room.joinRoom();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.capture).not.toHaveBeenCalled();
  finish();
  await next;
  expect(f.capture).toHaveBeenCalledTimes(stopped ? 1 : 0);
  expect(f.api.admit).toHaveBeenCalledTimes(1);
});

test('capability probe timeout preserves ordinary entry', async () => {
  const f = await fixture();
  f.bridge.getCapability.mockImplementation(() => new Promise(() => {}));
  const joining = f.room.joinRoom();
  await vi.advanceTimersByTimeAsync(800);
  await joining;
  expect(f.api.admit).not.toHaveBeenCalled();
  expect(f.browser).toHaveBeenCalledOnce();
});

test('local speaking and level are scoped to an enabled microphone and cleared at mute', async () => {
  const f = await fixture();
  await f.start();
  const ui = (await import('../../src/engine/core/room-device-ui.store')).useRoomDeviceUiStore();
  f.emit({ generation, sequence: 2, peers: [], localSpeaking: true, localLevel: 0.1 });
  expect(f.state.self?.speaking).toBe(true);
  expect(ui.micLevelDb).toBe(-20);
  f.controls.toggleMicrophoneMuted();
  expect(f.state.self?.speaking).toBe(false);
  expect(ui.micLevelDb).toBe(-100);
  f.emit({ generation, sequence: 3, peers: [], localSpeaking: true, localLevel: 1 });
  expect(ui.micLevelDb).toBe(-100);
});

test('a later acquisition can retry a failed stop only for the previous call', async () => {
  const f = await fixture();
  await f.start();
  f.bridge.stop.mockRejectedValueOnce(Error('first stop timed out'));
  f.room.leaveRoom();
  await vi.advanceTimersByTimeAsync(0);
  let stop = () => {};
  f.bridge.stop.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        stop = resolve;
      })
  );
  f.state.callId = 'private-call';
  const next = f.room.joinRoom();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.bridge.stop.mock.calls).toEqual([[{ callId: leaseId }], [{ callId: leaseId }]]);
  expect(f.capture).not.toHaveBeenCalled();
  stop();
  await next;
  expect(f.capture).toHaveBeenCalledOnce();
});

test('a pending browser microphone prompt prevents native reservation', async () => {
  const f = await fixture();
  const { acquireBrowserInput } = await import('../../src/engine/core/native-capture-cutoff');
  let rejectPrompt = () => {};
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: () =>
        new Promise((_resolve, reject) => {
          rejectPrompt = () => reject(Error('denied'));
        })
    }
  });
  const prompt = acquireBrowserInput({ audio: true }).catch(() => {});
  await f.start();
  expect(f.api.admit).not.toHaveBeenCalled();
  expect(f.bridge.startOwner).not.toHaveBeenCalled();
  rejectPrompt();
  await prompt;
});

test('changing to an unsupported profile during reservation fences only the returned seat', async () => {
  const f = await fixture();
  const admit = f.api.admit.getMockImplementation();
  if (!admit) throw Error('missing fixture admission');
  let finish = () => {};
  f.api.admit.mockImplementationOnce(
    (input) =>
      new Promise((resolve) => {
        finish = () => resolve(admit(input));
      })
  );
  const { joining } = await f.begin();
  f.snapshot();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.api.admit).toHaveBeenCalledOnce();
  f.state.noiseMode = 'rnnoise';
  finish();
  await joining;
  expect(f.api.lease).toHaveBeenCalledWith('legacy', { ...member, leaseId });
  expect(f.bridge.startOwner).not.toHaveBeenCalled();
  expect(f.browser).toHaveBeenCalledOnce();
});

test.each([
  [409, 'native_voice_capacity', true],
  [429, 'rate_limited', true],
  [0, 'unavailable', false]
] as const)(
  'empty status allows ordinary admission only for a definitive refusal (%i %s)',
  async (status, code, refused) => {
    const f = await fixture();
    const refusal = Error('refused or lost');
    f.api.admit.mockRejectedValue(refusal);
    vi.spyOn(f.ports.transport, 'failure').mockImplementation((error) =>
      error === refusal ? { code, status, message: code } : null
    );
    f.api.status.mockResolvedValue({ ok: true, version: 2, phase: 'none', leaseId: null, operationId: null });
    const { joining } = await f.begin();
    f.snapshot();
    await joining;
    expect(f.api.lease).not.toHaveBeenCalled();
    expect(f.capture).toHaveBeenCalledTimes(refused ? 1 : 0);
    expect(f.state.joined).toBe(refused);
  }
);

test('a fresh private renderer checks main-process physical cutoff before opening its first microphone', async () => {
  const f = await fixture();
  f.state.callId = 'private';
  let answer: (value: boolean) => void = () => {};
  const check = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        answer = resolve;
      })
  );
  f.ports.platform.desktop.nativeVoice = { ...f.bridge, awaitCaptureCutoff: check };
  const joining = f.room.joinRoom();
  await vi.advanceTimersByTimeAsync(0);
  expect(check).toHaveBeenCalledOnce();
  expect(f.capture).not.toHaveBeenCalled();
  answer(false);
  await joining;
  expect(f.capture).not.toHaveBeenCalled();
  expect(f.state.microphoneMissing).toBe(true);
});

async function privateFixture() {
  const f = await fixture();
  const callId = 'private-call';
  f.state.callId = callId;
  const candidate = {};
  privateService.probeNativePrivateCall.mockResolvedValue(candidate);
  privateService.connectNativePrivateCall.mockResolvedValue(true);
  const receipts = new Map<string, () => void>();
  const wait = vi.fn<NonNullable<CallTransport['waitForPrivateVoiceJoin']>>(
    (_callId, token) => new Promise((resolve) => receipts.set(token, resolve))
  );
  f.ports.transport.waitForPrivateVoiceJoin = wait;
  return { ...f, callId, candidate, receipts, wait };
}

test('a WebSocket interruption cuts off capture and waits for the replacement seat before fencing', async () => {
  const f = await fixture();
  await f.start();
  f.connectionState(false, 1);
  window.dispatchEvent(new Event('offline'));
  await vi.advanceTimersByTimeAsync(0);
  expect(f.bridge.stopWithReason).toHaveBeenCalledWith({ callId: leaseId, reason: 'realtime_disconnected' });
  expect(f.api.lease).not.toHaveBeenCalledWith('legacy', expect.anything());
  expect(f.browser).not.toHaveBeenCalled();

  f.connectionState(true, 2);
  window.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(0);
  expect(f.browser).not.toHaveBeenCalled();
  const newGeneration = 'd'.repeat(32);
  f.snapshot('active', false, peerId, false, [], false, newGeneration);
  await vi.advanceTimersByTimeAsync(0);
  expect(f.api.lease).toHaveBeenCalledWith('legacy', { ...member, leaseId, generation: newGeneration });
  expect(f.browser).toHaveBeenCalledOnce();
  expect(f.state.joined).toBe(true);
});

test('a native failure before the WebSocket closes retries its fence on the restored seat', async () => {
  const f = await fixture();
  await f.start();
  vi.spyOn(f.ports.transport, 'failure').mockReturnValue({ code: 'unavailable', status: 0, message: '' });
  f.api.lease.mockRejectedValueOnce(Error('Connection lost'));
  f.api.status.mockRejectedValueOnce(Error('Connection lost'));
  const handoff = f.owner.requireBrowserMedia('connection');
  await vi.advanceTimersByTimeAsync(500);
  expect(f.api.lease).toHaveBeenCalledWith('legacy', { ...member, leaseId });
  expect(f.api.lease.mock.calls.filter(([action]) => action === 'legacy')).toHaveLength(1);
  expect(f.requestResync).toHaveBeenCalledOnce();
  f.connectionState(false, 1);
  await vi.advanceTimersByTimeAsync(250);
  expect(f.browser).not.toHaveBeenCalled();

  f.connectionState(true, 2);
  const newGeneration = 'e'.repeat(32);
  f.snapshot('active', false, peerId, false, [], false, newGeneration);
  expect(await handoff).toBe(true);
  expect(f.api.lease).toHaveBeenCalledWith('legacy', { ...member, leaseId, generation: newGeneration });
  expect(f.state.joined).toBe(true);
});

test('going online on the same socket requires a new roster before Chromium handoff', async () => {
  const f = await fixture();
  await f.start();
  window.dispatchEvent(new Event('offline'));
  window.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(0);
  expect(f.bridge.stopWithReason).toHaveBeenCalledWith({ callId: leaseId, reason: 'realtime_disconnected' });
  expect(f.requestResync).toHaveBeenCalledOnce();
  expect(f.api.lease).not.toHaveBeenCalledWith('legacy', expect.anything());
  f.snapshot('active', false);
  await vi.advanceTimersByTimeAsync(0);
  expect(f.browser).toHaveBeenCalledOnce();
  expect(f.state.joined).toBe(true);
});

test('a private candidate requires both its correlated join receipt and its own active roster', async () => {
  const f = await privateFixture();
  const { joining } = await f.begin();
  expect(f.wait.mock.calls[0]?.slice(0, 2)).toEqual([f.callId, sessionToken]);
  f.receipts.get(sessionToken)?.();
  f.snapshot('preview');
  f.snapshot('active', true, 'different-peer');
  await vi.advanceTimersByTimeAsync(0);
  expect(privateService.connectNativePrivateCall).not.toHaveBeenCalled();
  expect(f.capture).not.toHaveBeenCalled();
  f.snapshot();
  await joining;
  expect(privateService.connectNativePrivateCall.mock.calls[0]?.[0]).toBe(f.candidate);
  expect(f.state.joined).toBe(true);
  expect(f.api.admit).not.toHaveBeenCalled();
  expect(f.bridge.startOwner).not.toHaveBeenCalled();
  expect(f.browser).not.toHaveBeenCalled();
  expect(f.capture).not.toHaveBeenCalled();
});

test('a late private join receipt after leaving cannot start either media path', async () => {
  const f = await privateFixture();
  const { joining } = await f.begin();
  f.snapshot();
  f.room.leaveRoom();
  f.receipts.get(sessionToken)?.();
  await joining;
  expect(privateService.resetNativePrivateCall).toHaveBeenCalled();
  expect(privateService.connectNativePrivateCall).not.toHaveBeenCalled();
  expect(f.api.admit).not.toHaveBeenCalled();
  expect(f.capture).not.toHaveBeenCalled();
  expect(f.browser).not.toHaveBeenCalled();
});

test('a transient browser admission failure reuses only the adopted private seat', async () => {
  const f = await privateFixture();
  const fresh = { roomId, peerId: 'rotated-peer', seatToken: 'r'.repeat(32) };
  privateService.connectNativePrivateCall.mockImplementation(async (_candidate, fallback, _failed, run) =>
    run(() => fallback(fresh), { privateSeat: 'adopt' })
  );
  const { LiveKitTransportError } = await import('../../src/engine/room/join-error');
  f.browser.mockRejectedValueOnce(new LiveKitTransportError());
  const { joining } = await f.begin();
  f.snapshot();
  f.receipts.get(sessionToken)?.();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.join).toHaveBeenCalledTimes(2);
  f.snapshot('active', false, fresh.peerId);
  f.receipts.get(fresh.seatToken)?.();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.requestResync).toHaveBeenCalledOnce();
  f.snapshot('active', false, fresh.peerId);
  await joining;
  expect(f.join).toHaveBeenCalledTimes(2);
  expect(f.browser).toHaveBeenCalledTimes(2);
  expect(f.state.joined).toBe(true);
  expect(f.state.peerId).toBe(fresh.peerId);
});

test('a lost private rotation response is replayed without waiting for the retired seat', async () => {
  const f = await privateFixture();
  const fresh = { roomId, peerId: 'rotated-peer', seatToken: 'r'.repeat(32) };
  const lostResponse = Error('Rotation response lost');
  const rotate = vi.fn<() => Promise<typeof fresh>>().mockResolvedValue(fresh).mockRejectedValueOnce(lostResponse);
  vi.spyOn(f.ports.transport, 'failure').mockImplementation((error) =>
    error === lostResponse ? { code: 'unavailable', status: 0, message: '' } : null
  );
  privateService.connectNativePrivateCall.mockImplementation(async (_candidate, fallback, _failed, run) => {
    const seat = await run(rotate, { privateSeat: 'rotate' });
    return run(() => fallback(seat), { privateSeat: 'adopt' });
  });
  const { joining } = await f.begin();
  f.snapshot();
  f.receipts.get(sessionToken)?.();
  await vi.advanceTimersByTimeAsync(0);
  expect(rotate).toHaveBeenCalledOnce();
  f.connectionState(false, 1);
  f.connectionState(true, 2);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(rotate).toHaveBeenCalledTimes(2);
  expect(f.join).toHaveBeenCalledTimes(2);
  expect(f.browser).not.toHaveBeenCalled();
  f.snapshot('active', false, fresh.peerId);
  f.receipts.get(fresh.seatToken)?.();
  await joining;
  expect(f.browser).toHaveBeenCalledOnce();
  expect(f.state.joined).toBe(true);
});

test.each(['peer', 'token'] as const)(
  'private browser handover rejects a reused %s before joining or capturing',
  async (reused) => {
    const f = await privateFixture();
    const { joining } = await f.begin();
    f.snapshot();
    f.receipts.get(sessionToken)?.();
    await joining;
    const openBrowser = privateService.connectNativePrivateCall.mock.calls[0]?.[1];
    if (!openBrowser) throw Error('missing private handover');
    const fresh = {
      roomId,
      peerId: reused === 'peer' ? peerId : 'rotated-peer',
      seatToken: reused === 'token' ? sessionToken : 'd'.repeat(32)
    };
    const handover = openBrowser(fresh);
    expect(f.join).toHaveBeenCalledOnce();
    expect(await handover).toBe(false);
    expect(f.state.peerId).toBe(peerId);
    expect(f.state.sessionToken).toBe(sessionToken);
    expect(f.capture).not.toHaveBeenCalled();
    expect(f.browser).not.toHaveBeenCalled();
  }
);

test.each([true, false])('private browser handover waits for the rotated seat and honours leave (%s)', async (stay) => {
  const f = await privateFixture();
  const { joining } = await f.begin();
  f.snapshot();
  await vi.advanceTimersByTimeAsync(0);
  expect(privateService.connectNativePrivateCall).not.toHaveBeenCalled();
  f.receipts.get(sessionToken)?.();
  await joining;
  const openBrowser = privateService.connectNativePrivateCall.mock.calls[0]?.[1];
  if (!openBrowser) throw Error('missing private handover');
  const fresh = { roomId, peerId: 'rotated-peer', seatToken: 'd'.repeat(32) };
  const handover = openBrowser(fresh);
  expect(f.state.sessionToken).toBe(fresh.seatToken);
  expect(f.state.peerId).toBe(fresh.peerId);
  expect(f.join.mock.lastCall).toEqual([
    expect.objectContaining({ roomId, peerId: fresh.peerId, sessionToken: fresh.seatToken }),
    f.callId
  ]);
  expect(f.wait.mock.lastCall?.slice(0, 2)).toEqual([f.callId, fresh.seatToken]);
  f.snapshot();
  f.receipts.get(fresh.seatToken)?.();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.capture).not.toHaveBeenCalled();
  expect(f.browser).not.toHaveBeenCalled();
  if (!stay) f.room.leaveRoom();
  f.snapshot('active', false, fresh.peerId);
  expect(await handover).toBe(stay);
  expect(f.capture).toHaveBeenCalledTimes(stay ? 1 : 0);
  expect(f.browser).toHaveBeenCalledTimes(stay ? 1 : 0);
  expect(f.api.admit).not.toHaveBeenCalled();
});

// Run the actual Chromium acquisition, DSP graph and publication pipeline. Only
// the hardware, Web Audio nodes and the final SFU publish are stand-ins.
function installBrowserMedia(f: Awaited<ReturnType<typeof fixture>>) {
  f.capture.mockRestore();
  const raw = new FakeMediaStreamTrack('input', 'audio');
  const output = new FakeMediaStreamTrack('processed', 'audio');
  const getUserMedia = vi.fn(async () => new FakeMediaStream([raw]));
  vi.stubGlobal('MediaStream', FakeMediaStream);
  vi.stubGlobal('MediaStreamTrack', FakeMediaStreamTrack);
  vi.stubGlobal('navigator', {
    userAgent: navigator.userAgent,
    mediaDevices: { getUserMedia, enumerateDevices: async () => [] }
  });
  const node = () => ({ connect() {}, disconnect() {} });
  const param = () => ({ value: 0, setTargetAtTime() {}, cancelScheduledValues() {}, setValueAtTime() {} });
  vi.stubGlobal(
    'AudioContext',
    class {
      currentTime = 0;
      createMediaStreamSource = node;
      createMediaStreamDestination = () => ({ ...node(), stream: new FakeMediaStream([output]) });
      createGain = () => ({ ...node(), gain: param() });
      createDynamicsCompressor = () => ({
        ...node(),
        threshold: param(),
        knee: param(),
        ratio: param(),
        attack: param(),
        release: param()
      });
      async resume() {}
      async close() {}
    }
  );
  const room = markRaw(new Room());
  const publication = new LocalTrackPublication(
    Track.Kind.Audio,
    new TrackInfo({ sid: 'TR_fixture', name: 'microphone' })
  );
  const publish = vi.spyOn(room.localParticipant, 'publishTrack').mockResolvedValue(publication);
  f.browser.mockImplementationOnce(async () => {
    f.state.livekitRoom = room;
    return true;
  });
  return { getUserMedia, publish, raw, output };
}

test.each(['PTT up', 'muted', 'deafened', 'server muted', 'private fresh seat'] as const)(
  'browser handover with %s opens and publishes its microphone only after explicit intent',
  async (reason) => {
    const privateCall = reason === 'private fresh seat' ? await privateFixture() : undefined;
    const f = privateCall ?? (await fixture());
    const { getUserMedia, publish, raw, output } = installBrowserMedia(f);
    if (privateCall) {
      f.state.muted = true;
      const { joining } = await f.begin();
      f.snapshot();
      privateCall.receipts.get(sessionToken)?.();
      await joining;
      const openBrowser = privateService.connectNativePrivateCall.mock.calls[0]?.[1];
      if (!openBrowser) throw Error('missing private handover');
      const fresh = { roomId, peerId: 'rotated-peer', seatToken: 'd'.repeat(32) };
      const handover = openBrowser(fresh);
      f.snapshot('active', false, fresh.peerId);
      privateCall.receipts.get(fresh.seatToken)?.();
      expect(await handover).toBe(true);
    } else {
      await f.start();
      if (reason === 'PTT up') f.controls.setMicrophoneMode('push-to-talk');
      if (reason === 'muted') f.controls.toggleMicrophoneMuted();
      if (reason === 'deafened') f.controls.toggleOutputMute();
      if (reason === 'server muted') f.snapshot('active', true, peerId, true);
      await vi.advanceTimersByTimeAsync(0);
      expect(await f.owner.requireBrowserMedia()).toBe(true);
    }
    expect(f.browser).toHaveBeenCalledOnce();
    expect(f.state.localStream).toBeNull();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    if (reason === 'server muted') {
      f.controls.toggleMicrophoneMuted();
      await vi.advanceTimersByTimeAsync(0);
      expect(getUserMedia).not.toHaveBeenCalled();
      f.snapshot();
    }
    if (reason === 'PTT up') expect(f.controls.beginPushToTalk()).toBe(true);
    else if (reason === 'deafened') f.controls.toggleOutputMute({ unmuteMicrophone: true });
    else f.controls.toggleMicrophoneMuted();
    await vi.advanceTimersByTimeAsync(0);
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledOnce();
    expect(publish.mock.calls[0]?.[0]).toBe(output);
    expect(f.state.localRawStream?.getAudioTracks()[0]).toBe(raw);
    expect(raw.enabled && output.enabled).toBe(true);
    if (reason === 'PTT up') {
      f.controls.endPushToTalk({ immediate: true });
      expect(output.enabled).toBe(false);
    }
  }
);

test('releasing PTT before a browser permission prompt resolves disposes the input without publishing it', async () => {
  const f = await fixture();
  const { getUserMedia, publish, raw } = installBrowserMedia(f);
  let grant = () => {};
  getUserMedia.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        grant = () => resolve(new FakeMediaStream([raw]));
      })
  );
  f.state.microphoneMode = 'push-to-talk';
  await f.start();
  expect(await f.owner.requireBrowserMedia()).toBe(true);
  expect(getUserMedia).not.toHaveBeenCalled();
  expect(f.controls.beginPushToTalk()).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(getUserMedia).toHaveBeenCalledOnce();
  f.controls.endPushToTalk({ immediate: true });
  grant();
  await vi.advanceTimersByTimeAsync(0);
  expect(raw.readyState).toBe('ended');
  expect(f.state.localStream).toBeNull();
  expect(publish).not.toHaveBeenCalled();
});

async function mixedFixture(shellEnabled = true) {
  const f = await fixture();
  const bridge = f.bridge;
  const push = vi.fn<NonNullable<NativeOwnerCommands['pushOwnerPlayout']>>(accept);
  f.ports.platform.desktop.nativeVoice = { ...bridge, pushOwnerPlayout: push };
  bridge.getCapability.mockResolvedValue({
    ...multiModeCapability,
    ownerAudio: { ...multiModeCapability.ownerAudio, ...(shellEnabled && { browserPlayoutVersion: 1 }) }
  });
  f.ports.transport.nativeOwner = { ...f.api, media: { admit: vi.fn(), lease: vi.fn() } };
  const { NativeOwnerMedia } = await import('../../src/engine/services/native-owner-media');
  const room = markRaw(new Room());
  let active = false;
  const videoRoom = vi
    .spyOn(NativeOwnerMedia.prototype, 'room', 'get')
    .mockImplementation(() => (active ? room : undefined));
  const ensure = vi.spyOn(NativeOwnerMedia.prototype, 'ensure').mockImplementation(async () => {
    active = true;
    return true;
  });
  const idle = vi.spyOn(NativeOwnerMedia.prototype, 'idle').mockImplementation(async () => {
    active = false;
    return true;
  });
  const retire = vi.spyOn(NativeOwnerMedia.prototype, 'retire').mockResolvedValue(true);
  const sync = vi.spyOn(NativeOwnerMedia.prototype, 'sync').mockImplementation(() => {});
  const pcm = new Int16Array(480);
  const stopBus = vi.fn(async () => {});
  const bus = vi
    .spyOn(await import('../../src/engine/services/audio-bus'), 'beginOwnerBrowserPlayout')
    .mockImplementation(async (send) => {
      if (!(await send(1, pcm))) throw Error('First render block rejected');
      return { stop: stopBus };
    });
  const seat = (enabled = true) => f.snapshot('active', true, peerId, false, [], enabled);
  const startMixed = async (enabled = true) => {
    const { joining } = await f.begin();
    seat(enabled);
    await joining;
  };
  const useRealCompanion = () => {
    videoRoom.mockRestore();
    ensure.mockRestore();
    idle.mockRestore();
    retire.mockRestore();
    sync.mockRestore();
  };
  return {
    ...f,
    bus,
    stopBus,
    ensure,
    idle,
    retire,
    room,
    push,
    pcm,
    seat,
    startMixed,
    useRealCompanion,
    leave: f.room.leaveRoom
  };
}

// The refusal of the next PCM block often reaches the page before the helper's own fault event.
test.for(['pipe-error', 'session-stopped'])(
  'a playout block refused by a lost helper (%s) releases push-to-talk before the browser takes over',
  async (code) => {
    const f = await mixedFixture();
    f.state.microphoneMode = 'push-to-talk';
    await f.startMixed();
    expect(f.controls.beginPushToTalk(7)).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    const send = f.bus.mock.calls[0]?.[0];
    if (!send) throw Error('missing playout callback');
    f.push.mockResolvedValueOnce({ ok: false, code });
    expect(await send(2, f.pcm)).toBe(false);
    f.bus.mock.calls[0]?.[1]('playout-rejected');
    await vi.advanceTimersByTimeAsync(0);
    expect(f.browser).toHaveBeenCalledOnce();
    expect(f.state.pushToTalkActive).toBe(false);
    expect(f.state.muted).toBe(true);
    expect(f.capture).not.toHaveBeenCalled();
  }
);

test('a playout block refused by a busy helper keeps an open microphone through the handover', async () => {
  const f = await mixedFixture();
  await f.startMixed();
  const send = f.bus.mock.calls[0]?.[0];
  if (!send) throw Error('missing playout callback');
  f.push.mockResolvedValueOnce({ ok: false, code: 'too-many-requests' });
  expect(await send(2, f.pcm)).toBe(false);
  f.bus.mock.calls[0]?.[1]('playout-rejected');
  await vi.advanceTimersByTimeAsync(0);
  expect(f.browser).toHaveBeenCalledOnce();
  expect(f.state.muted).toBe(false);
});

test('mixed voice-only entry accepts generation-bound PCM before capture and ignores the retired bus', async () => {
  const f = await mixedFixture();
  let acceptBlock = () => {};
  f.push.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        acceptBlock = () => resolve({ ok: true });
      })
  );
  const { joining } = await f.begin();
  f.seat();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.bridge.armOwner).toHaveBeenCalledBefore(f.push);
  expect(f.push).toHaveBeenCalledExactlyOnceWith({ callId: leaseId, leaseId, generation, sequence: 1, pcm: f.pcm });
  expect(f.bridge.setOwnerMic).not.toHaveBeenCalled();
  acceptBlock();
  await joining;
  expect(f.bridge.setOwnerMic.mock.lastCall?.[0].enabled).toBe(true);
  expect(f.ensure).not.toHaveBeenCalled();
  expect(f.owner.getBrowserVideoRoom()).toBeNull();
  expect(f.capture).not.toHaveBeenCalled();
  expect(f.browser).not.toHaveBeenCalled();
  const send = f.bus.mock.calls[0]?.[0];
  if (!send) throw Error('missing playout callback');
  let acceptPending = () => {};
  f.push.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        acceptPending = () => resolve({ ok: true });
      })
  );
  const pending = send(2, f.pcm);
  f.leave();
  acceptPending();
  expect(await pending).toBe(false);
  expect(await send(3, f.pcm)).toBe(false);
  expect(f.push).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(0);
  expect(f.stopBus).toHaveBeenCalledOnce();
});

test.each(['I420', 'NV12'])('the ordinary camera button publishes and revokes a consented %s track', async (format) => {
  const f = await mixedFixture();
  const ySize = 1280 * 720;
  const chromaSize = ySize / 4;
  const expected = new Uint8Array(ySize + 2 * chromaSize);
  const captured = new Uint8Array(expected.length);
  for (let i = 0; i < ySize; i++) expected[i] = i % 251;
  captured.set(expected.subarray(0, ySize));
  for (let i = 0; i < chromaSize; i++) {
    const u = i % 256;
    const v = 255 - u;
    expected[ySize + i] = u;
    expected[ySize + chromaSize + i] = v;
    captured[ySize + (format === 'NV12' ? 2 * i : i)] = u;
    captured[ySize + (format === 'NV12' ? 2 * i + 1 : chromaSize + i)] = v;
  }
  const frame = {
    format,
    visibleRect: { x: 0, y: 0, width: 1280, height: 720 },
    displayWidth: 960,
    displayHeight: 540,
    colorSpace: { transfer: 'smpte170m' },
    timestamp: 1000,
    copyTo: vi.fn(async (destination: Uint8Array) => {
      destination.set(captured);
      return [];
    }),
    close: vi.fn()
  };
  vi.stubGlobal('VideoFrame', function VideoFrame() {});
  const secondFrame = {
    ...frame,
    timestamp: 100_000,
    copyTo: vi.fn(async (destination: Uint8Array) => {
      destination.set(captured);
      return [];
    }),
    close: vi.fn()
  };
  let offerSecondFrame: () => void = () => {
    throw Error('missing camera processor');
  };
  vi.stubGlobal(
    'MediaStreamTrackProcessor',
    class {
      readable = new ReadableStream<typeof frame>({
        start(sink) {
          sink.enqueue(frame);
          offerSecondFrame = () => sink.enqueue(secondFrame);
        }
      });
    }
  );
  const grant = vi.fn<NonNullable<NonNullable<CallTransport['nativeOwner']>['rawVideo']>>(async () => ({
    ok: true,
    version: 2,
    leaseId,
    expiresAt: Date.now() + 60_000
  }));
  let demandSid = 'TR_camera';
  const raw = vi.fn<NonNullable<NativeOwnerCommands['ownerRawVideo']>>(async ({ command }) => {
    if (command === 'owner-raw-video-add') return { ok: true, sid: 'TR_camera' };
    if (command === 'owner-raw-video-remove') return { ok: true, removed: true };
    if (command === 'owner-raw-video-demand') return { ok: true, sid: demandSid, needed: false };
    return { ok: true, accepted: true };
  });
  raw.mockResolvedValueOnce({ ok: false, code: 'video-source-denied' });
  f.ports.platform.desktop.nativeVoice = { ...f.bridge, pushOwnerPlayout: f.push, ownerRawVideo: raw };
  f.ports.transport.nativeOwner = { ...f.api, media: { admit: vi.fn(), lease: vi.fn() }, rawVideo: grant };
  f.bridge.getCapability.mockResolvedValue({
    ...multiModeCapability,
    rawVideoVersion: 1,
    ownerAudio: { ...multiModeCapability.ownerAudio, browserPlayoutVersion: 1 }
  });
  const supportsDemand = format === 'NV12';
  f.bridge.startOwner.mockResolvedValue({
    ok: true,
    rawVideoVersion: 1,
    ...(supportsDemand && { rawVideoDemandVersion: 1 })
  });
  await f.startMixed();
  expect(f.owner.canTryOwnerRawVideo()).toBe(true);
  expect(grant).not.toHaveBeenCalled();
  f.ports.transport.realtime.requestMediaGrant = async () => ({ roomId, kind: 'camera', granted: true });
  const track = new FakeMediaStreamTrack('consented-camera', 'video');
  vi.spyOn(track, 'getSettings').mockReturnValue({ width: 960, height: 540, frameRate: 24 });
  const camera = markRaw(new FakeMediaStream([track]));
  const getUserMedia = vi.fn(async () => camera);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  const { toggleCamera } = await import('../../src/engine/services/camera-service');
  const starting = toggleCamera();
  await vi.advanceTimersByTimeAsync(0);
  expect(raw).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(50);
  await starting;
  expect(getUserMedia).toHaveBeenCalledBefore(grant);
  expect(grant).toHaveBeenCalledExactlyOnceWith({ ...member, leaseId, camera: true, screen: false });
  expect(raw.mock.calls.map(([message]) => message.command)).toEqual([
    'owner-raw-video-add',
    'owner-raw-video-add',
    'owner-raw-video-frame',
    ...(supportsDemand ? ['owner-raw-video-demand'] : [])
  ]);
  expect(raw.mock.calls[2]?.[0].payload).toMatchObject({ width: 1280, height: 720, sequence: 1 });
  const sent = raw.mock.calls[2]?.[0];
  if (sent?.command !== 'owner-raw-video-frame') throw Error('missing raw camera frame');
  expect(frame.copyTo.mock.calls[0]?.[0]).toBe(sent.payload.bytes);
  expect(sent.payload.bytes.byteLength).toBe(expected.length);
  expect(sent.payload.bytes.every((byte, i) => byte === expected[i])).toBe(true);
  expect(frame.close).toHaveBeenCalledOnce();
  offerSecondFrame();
  await vi.advanceTimersByTimeAsync(350);
  if (supportsDemand) {
    expect(secondFrame.copyTo).not.toHaveBeenCalled();
    expect(track.readyState).toBe('live');
    // A reply for a different publication must release the pause.
    demandSid = 'TR_retired';
    await vi.advanceTimersByTimeAsync(100);
  }
  expect(secondFrame.copyTo).toHaveBeenCalledOnce();
  expect(secondFrame.close).toHaveBeenCalledOnce();
  expect(raw.mock.calls.filter(([request]) => request.command === 'owner-raw-video-frame')).toHaveLength(2);
  expect(f.state.localCameraStream).toBe(camera);
  expect(f.ensure).not.toHaveBeenCalled();
  await toggleCamera();
  expect(track.readyState).toBe('ended');
  expect(raw.mock.lastCall?.[0]).toMatchObject({ command: 'owner-raw-video-remove', payload: { sid: 'TR_camera' } });
  expect(grant).toHaveBeenLastCalledWith({ ...member, leaseId, camera: false, screen: false });
  expect(f.bridge.stop).not.toHaveBeenCalled();
  expect(f.browser).not.toHaveBeenCalled();
});

test('mixed camera and screen demand expands and shrinks exact companion sources while native voice stays active', async () => {
  const f = await mixedFixture();
  await f.startMixed();
  const companion = nativeVoiceMediaIdentity(remote, 'eeeeeeee-bbbb-cccc-dddd-eeeeeeeeeeee');
  const camera = { ...micTrack, kind: 'video', source: 'camera', sid: 'TR_cam' } as const;
  const grant = (revision: number, cameraAllowed: boolean) =>
    f.realtimeEvent({
      type: 'room.media_owners.updated',
      payload: {
        roomId,
        version: 2,
        revision,
        mediaRevision: 0,
        owners: [
          {
            peerId: remote,
            identity: mapped,
            ...(cameraAllowed && { media: { identity: companion, sources: ['camera'] } })
          }
        ]
      }
    });
  grant(2, true);
  f.emit({
    generation,
    sequence: 2,
    peers: [
      {
        identity: companion,
        speaking: true,
        tracks: [
          { ...micTrack, sid: 'TR_forged_mic' },
          { ...camera, source: 'screen_share', sid: 'TR_ungranted_screen' }
        ]
      },
      { identity: mapped, speaking: false, tracks: [micTrack, { ...camera, sid: 'TR_wrong_publisher' }] }
    ]
  });
  expect(f.ensure).not.toHaveBeenCalled();
  expect(f.bridge.update.mock.lastCall?.[0].tracks).toEqual(['TR_voice']);
  f.emit({ generation, sequence: 3, peers: [{ identity: companion, speaking: false, tracks: [camera] }] });
  expect(f.ensure).toHaveBeenLastCalledWith([]);
  expect(f.owner.getBrowserVideoRoom()).toBe(f.room);
  f.state.cameraStarting = true;
  expect(await f.owner.prepareBrowserVideo(['camera'])).toBe(true);
  f.state.localCameraStream = markRaw(new FakeMediaStream([new FakeMediaStreamTrack('camera', 'video')]));
  f.state.cameraStarting = false;
  f.state.screenStarting = true;
  expect(await f.owner.prepareBrowserVideo(['screen_share', 'screen_share_audio'])).toBe(true);
  f.state.localScreenStream = markRaw(
    new FakeMediaStream([
      new FakeMediaStreamTrack('screen', 'video'),
      new FakeMediaStreamTrack('shared-audio', 'audio')
    ])
  );
  f.state.screenStarting = false;
  f.state.localCameraStream = null;
  f.state.localScreenStream = markRaw(new FakeMediaStream([new FakeMediaStreamTrack('screen', 'video')]));
  f.state.localScreenStream = null;
  expect(f.ensure.mock.calls.map(([sources]) => sources)).toEqual([
    [],
    ['camera'],
    ['camera', 'screen_share', 'screen_share_audio'],
    ['screen_share', 'screen_share_audio'],
    ['screen_share'],
    []
  ]);
  grant(3, false);
  grant(2, true);
  f.emit({ generation, sequence: 4, peers: [{ identity: companion, speaking: true, tracks: [camera, micTrack] }] });
  expect(f.owner.getBrowserVideoRoom()).toBeNull();
  expect(f.browser).not.toHaveBeenCalled();
  expect(f.capture).not.toHaveBeenCalled();
  expect(f.bridge.stop).not.toHaveBeenCalled();
});

test.each(['bus fault', 'seat revocation'] as const)(
  'mixed %s waits for companion retirement, parent fence and physical cutoff',
  async (failure) => {
    const f = await mixedFixture();
    await f.startMixed();
    f.state.cameraStarting = true;
    expect(await f.owner.prepareBrowserVideo(['camera'])).toBe(true);
    let retired = () => {};
    let fenced = () => {};
    let stopped = () => {};
    f.retire.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          retired = () => resolve(false);
        })
    );
    f.api.lease.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          fenced = () => resolve({ ok: true, version: 2, leaseId, expiresAt: Date.now() });
        })
    );
    f.bridge.stopWithReason.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          stopped = resolve;
        })
    );
    if (failure === 'bus fault') f.bus.mock.calls[0]?.[1]();
    else f.seat(false);
    expect(f.retire).toHaveBeenCalledOnce();
    expect(f.bridge.stopWithReason).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.api.lease).not.toHaveBeenCalledWith('legacy', { ...member, leaseId });
    retired();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.api.lease).toHaveBeenLastCalledWith('legacy', { ...member, leaseId });
    fenced();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.browser).not.toHaveBeenCalled();
    expect(f.capture).not.toHaveBeenCalled();
    stopped();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.stopBus).toHaveBeenCalledBefore(f.browser);
    expect(f.browser).toHaveBeenCalledOnce();
  }
);

test.each(['shell', 'seat'] as const)(
  'a cold entry without the mixed %s flag keeps the previous route',
  async (missing) => {
    const f = await mixedFixture(missing !== 'shell');
    await f.startMixed(missing !== 'seat');
    expect(f.bus).not.toHaveBeenCalled();
    expect(f.ensure).not.toHaveBeenCalled();
    expect(f.bridge.setOwnerMic.mock.lastCall?.[0].enabled).toBe(true);
    expect(await f.owner.prepareBrowserVideo(['camera'])).toBe(true);
    expect(f.api.lease).toHaveBeenLastCalledWith('legacy', { ...member, leaseId });
    expect(f.browser).toHaveBeenCalledOnce();
  }
);

test('a refused first playout block fences the owner without opening the native microphone', async () => {
  const f = await mixedFixture();
  f.push.mockResolvedValueOnce({ ok: false, code: 'unavailable' });
  await f.startMixed();
  expect(f.bridge.setOwnerMic).not.toHaveBeenCalled();
  expect(f.bridge.stopWithReason).toHaveBeenCalledOnce();
  expect(f.api.lease).toHaveBeenLastCalledWith('legacy', { ...member, leaseId });
  expect(f.browser).toHaveBeenCalledOnce();
});

test('a bus fault with unconfirmed child retirement and parent fence keeps browser capture closed', async () => {
  const f = await mixedFixture();
  await f.startMixed();
  f.state.cameraStarting = true;
  expect(await f.owner.prepareBrowserVideo(['camera'])).toBe(true);
  f.retire.mockResolvedValue(false);
  f.api.lease.mockRejectedValue(Error('Parent fence unavailable'));
  f.api.status.mockRejectedValue(Error('Status unavailable'));
  f.bus.mock.calls[0]?.[1]();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.bridge.stopWithReason).toHaveBeenCalledOnce();
  expect(f.api.lease).toHaveBeenLastCalledWith('legacy', { ...member, leaseId });
  expect(f.capture).not.toHaveBeenCalled();
  expect(f.browser).not.toHaveBeenCalled();
  expect(f.state.voiceRecoveryFailed).toBe(true);
});

test('ordinary mixed entry uses scoped LiveKit children for remote camera and local camera plus screen', async () => {
  const f = await mixedFixture();
  f.useRealCompanion();
  const remoteMedia = nativeVoiceMediaIdentity(remote, 'eeeeeeee-1111-2222-3333-444444444444');
  const camera = fakePublication('camera', { kind: 'video' });
  const microphone = fakePublication('microphone', { kind: 'audio', isDesired: true });
  const ungranted = fakePublication('screen-video', {
    kind: 'video',
    source: Track.Source.ScreenShare,
    isDesired: true
  });
  const participant = fakeParticipant(remoteMedia, [camera.publication, microphone.publication, ungranted.publication]);
  const mediaRequests: string[][] = [];
  const media = {
    admit: vi.fn<NativeOwnerMediaApi['admit']>(async ({ sources }) => {
      mediaRequests.push([...sources]);
      const mediaLeaseId = '12345678-1111-2222-3333-' + String(mediaRequests.length).padStart(12, '0');
      return {
        ok: true,
        version: 1,
        ownerLeaseId: leaseId,
        mediaLeaseId,
        expiresAt: Date.now() + 60_000,
        room: 'sfu-room',
        url: 'wss://media.invalid',
        token: mediaLeaseId,
        identity: nativeVoiceMediaIdentity(peerId, mediaLeaseId),
        sources
      };
    }),
    lease: vi.fn<NativeOwnerMediaApi['lease']>(async (_action, { mediaLeaseId }) => ({
      ok: true,
      version: 1,
      ownerLeaseId: leaseId,
      mediaLeaseId,
      expiresAt: Date.now() + 60_000
    }))
  };
  f.ports.transport.nativeOwner = { ...f.api, media };
  const runtime = await import('../../src/engine/media/livekit-runtime');
  const sdk = await runtime.loadLiveKitClient();
  const connections: Array<{ url: string; token: string; autoSubscribe: boolean | undefined }> = [];
  const publications: Array<Track.Source | undefined> = [];
  class OfflineRoom extends Room {
    constructor(...args: ConstructorParameters<typeof Room>) {
      super(...args);
      vi.spyOn<Room, 'connect'>(this, 'connect').mockImplementation(async (url, token, options) => {
        connections.push({ url, token, autoSubscribe: options?.autoSubscribe });
        Object.defineProperty(this, 'name', { value: 'sfu-room' });
        Object.defineProperty(this.localParticipant, 'identity', { value: nativeVoiceMediaIdentity(peerId, token) });
        Object.defineProperty(this, 'remoteParticipants', { value: new Map([[remoteMedia, participant]]) });
      });
      vi.spyOn<Room, 'disconnect'>(this, 'disconnect').mockResolvedValue(undefined);
      vi.spyOn(this.localParticipant, 'publishTrack').mockImplementation(async (track, options) => {
        publications.push(options?.source);
        const kind = track.kind === 'video' ? Track.Kind.Video : Track.Kind.Audio;
        const publication = new LocalTrackPublication(kind, new TrackInfo({ sid: `TR_local_${publications.length}` }));
        Object.defineProperty(publication, 'track', {
          value: 'mediaStreamTrack' in track ? track : { mediaStreamTrack: track }
        });
        this.localParticipant.trackPublications.set(publication.trackSid, publication);
        return publication;
      });
      vi.spyOn(this.localParticipant, 'unpublishTrack').mockResolvedValue(undefined);
    }
  }
  vi.spyOn(runtime, 'loadLiveKitClient').mockResolvedValue({ ...sdk, Room: OfflineRoom });
  const gum = vi.fn(async (constraints: MediaStreamConstraints) => {
    if (constraints.audio || !constraints.video) throw Error('Unexpected microphone acquisition');
    return new FakeMediaStream([new FakeMediaStreamTrack('local-camera', 'video')]);
  });
  const display = vi.fn(
    async () =>
      new FakeMediaStream([
        new FakeMediaStreamTrack('local-screen', 'video'),
        new FakeMediaStreamTrack('screen-audio', 'audio')
      ])
  );
  vi.stubGlobal('RTCRtpSender', {
    getCapabilities: () => ({ codecs: [{ mimeType: 'video/VP9' }, { mimeType: 'video/H264' }] })
  });
  vi.stubGlobal('MediaStream', FakeMediaStream);
  vi.stubGlobal('MediaStreamTrack', FakeMediaStreamTrack);
  vi.stubGlobal('navigator', {
    userAgent: navigator.userAgent,
    mediaDevices: { getUserMedia: gum, getDisplayMedia: display, enumerateDevices: async () => [] }
  });
  f.ports.mediaPolicy = { camera: true };
  f.ports.transport.realtime.requestMediaGrant = vi.fn(async () => null);
  await f.startMixed();
  f.realtimeEvent({
    type: 'room.media_owners.updated',
    payload: {
      roomId,
      version: 2,
      revision: 2,
      mediaRevision: 0,
      owners: [{ peerId: remote, identity: mapped, media: { identity: remoteMedia, sources: ['camera'] } }]
    }
  });
  expect(mediaRequests).toEqual([]);
  f.emit({
    generation,
    sequence: 2,
    peers: [
      {
        identity: remoteMedia,
        speaking: false,
        tracks: [{ ...micTrack, sid: 'TR_remote_camera', kind: 'video', source: 'camera' }]
      }
    ]
  });
  expect(await f.owner.prepareBrowserVideo([])).toBe(true);
  expect(mediaRequests).toEqual([[]]);
  expect(camera.calls.subscribed).toContain(true);
  expect(microphone.calls.subscribed).toContain(false);
  expect(ungranted.calls.subscribed).toContain(false);
  const { toggleCamera } = await import('../../src/engine/services/camera-service');
  await toggleCamera();
  expect(f.state.localCameraStream?.getVideoTracks()).toHaveLength(1);
  const { handleScreenButtonClick } = await import('../../src/engine/services/screen-share-service');
  await handleScreenButtonClick();
  expect(f.state.localScreenStream?.getVideoTracks()).toHaveLength(1);
  expect(mediaRequests).toEqual([[], ['camera'], ['camera', 'screen_share', 'screen_share_audio']]);
  const operations = media.admit.mock.calls.map(([{ operationId }]) => operationId);
  expect(new Set(operations).size).toBe(3);
  expect(operations.every((operation) => operation.length === 36)).toBe(true);
  expect(media.admit.mock.calls.map(([{ operationId: _, ...input }]) => input)).toEqual(
    mediaRequests.map((sources) => ({
      ...member,
      version: 1,
      leaseId,
      sources
    }))
  );
  expect(connections.map((connection) => connection.autoSubscribe)).toEqual([false, false, false]);
  expect(media.lease.mock.calls.map(([action]) => action)).toEqual([
    'activate',
    'retire',
    'activate',
    'retire',
    'activate'
  ]);
  expect(publications).toContain(Track.Source.Camera);
  expect(publications).toContain(Track.Source.ScreenShare);
  expect(publications).toContain(Track.Source.ScreenShareAudio);
  expect(publications).not.toContain(Track.Source.Microphone);
  expect(gum).toHaveBeenCalledOnce();
  expect(gum.mock.calls[0]?.[0].audio).toBeFalsy();
  expect(display).toHaveBeenCalledOnce();
  expect(f.bridge.setOwnerMic.mock.lastCall?.[0].enabled).toBe(true);
  expect(f.state.livekitRoom).toBeNull();
  expect(f.capture).not.toHaveBeenCalled();
  expect(f.browser).not.toHaveBeenCalled();
});

test('private calls, default preference and older shells do not negotiate an owner', async () => {
  const f = await fixture();
  f.state.callId = 'private-call';
  expect(f.owner.probeNativeOwner()).toBeUndefined();
  f.state.callId = undefined;
  f.ports.platform.desktop.nativeVoicePreference = 'default';
  expect(f.owner.probeNativeOwner()).toBeUndefined();
  f.ports.platform.desktop.nativeVoicePreference = 'on';
  f.bridge.getCapability.mockResolvedValue({ available: true, protocol: { major: 1, minor: 2 } });
  expect(await f.owner.probeNativeOwner()).toBeUndefined();
  expect(f.api.admit).not.toHaveBeenCalled();
});

async function report() {
  return (await import('../../src/engine/services/native-voice-receive')).nativeVoiceTelemetryForReport();
}

test.each<[string, (f: Awaited<ReturnType<typeof fixture>>) => unknown, object]>([
  [
    'helper fault',
    (f) => f.event({ kind: 'fault', callId: leaseId, code: 'output-not-rendering' }),
    { fallback: 'helper_fault', code: 'output-not-rendering' }
  ],
  ['helper stop', (f) => f.event({ kind: 'stopped', callId: leaseId }), { fallback: 'helper_stopped' }],
  [
    'transport loss',
    (f) => f.event({ kind: 'transport', callId: leaseId, state: 'reconnecting' }),
    { fallback: 'transport_disconnected' }
  ],
  [
    'lost output',
    (f) =>
      f.event({
        kind: 'device',
        callId: leaseId,
        outputDeviceId: null,
        effectiveOutputDeviceId: null,
        defaultOutputDeviceId: null,
        fallback: null,
        muted: false
      }),
    { fallback: 'unsupported_output', cause: 'output_lost' }
  ],
  ['stalled playout', () => vi.advanceTimersByTimeAsync(4_500), { fallback: 'stats_stalled' }],
  [
    'refused microphone command',
    (f) => {
      f.controls.toggleMicrophoneMuted();
      f.bridge.setOwnerMic.mockResolvedValueOnce({ ok: false, code: 'device-lost' });
      f.controls.toggleMicrophoneMuted();
    },
    { fallback: 'update_failed', cause: 'capture_failed', code: 'device-lost' }
  ],
  [
    'refused processing command',
    (f) => {
      f.state.muted = true;
      f.bridge.setOwnerProcessing.mockResolvedValueOnce({ ok: false, code: 'bad-payload' });
      f.state.microphoneVolume = 50;
    },
    { fallback: 'update_failed', cause: 'processing_failed', code: 'bad-payload' }
  ],
  [
    'unreachable renewal',
    async (f) => {
      f.api.lease.mockRejectedValueOnce(Error('offline'));
      for (let second = 0; second < 20; second++) {
        f.event(playoutSample(second, second * 50, second * 48_000));
        await vi.advanceTimersByTimeAsync(1000);
      }
    },
    { fallback: 'renewal_unreachable' }
  ],
  [
    'refused helper renewal',
    async (f) => {
      f.bridge.renewOwner.mockResolvedValueOnce({ ok: false, code: 'session-stopped' });
      for (let second = 0; second < 20; second++) {
        f.event(playoutSample(second, second * 50, second * 48_000));
        await vi.advanceTimersByTimeAsync(1000);
      }
    },
    { fallback: 'admission_refused', cause: 'renewal_failed', code: 'session-stopped' }
  ],
  ['seat revocation', (f) => f.owner.revokeOwnerSeat(generation), { fallback: 'admission_revoked' }],
  [
    'lost realtime connection',
    (f) => f.connectionState(false, 1),
    { fallback: 'transport_disconnected', cause: 'realtime_disconnected' }
  ]
])('a %s reports why the owner fell back', async (_name, fail, expected) => {
  const f = await fixture();
  await f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(await report()).toEqual({ started: true, handedOff: true });
  await fail(f);
  await vi.advanceTimersByTimeAsync(0);
  expect(await report()).toEqual({ started: true, handedOff: true, ...expected });
});

test.each<[string, (f: Awaited<ReturnType<typeof fixture>>) => unknown]>([
  ['a settings change', (f) => (f.state.microphoneVolume = 150)],
  ['video', (f) => f.owner.requireBrowserMedia()],
  [
    'turning the preference off',
    (f) => {
      f.ports.platform.desktop.nativeVoicePreference = 'off';
      f.owner.revokeOwnerSeat(generation);
    }
  ]
])('%s moves to the browser without reporting a failure', async (_name, act) => {
  const f = await fixture();
  await f.start();
  await act(f);
  await vi.advanceTimersByTimeAsync(0);
  expect(f.browser).toHaveBeenCalledOnce();
  expect(await report()).toEqual({ started: true, handedOff: true });
});

test.each<[string, (f: Awaited<ReturnType<typeof fixture>>) => unknown, object]>([
  [
    'refused admission',
    (f) => {
      vi.spyOn(f.ports.transport, 'failure').mockReturnValue({
        code: 'native_voice_capacity',
        status: 409,
        message: ''
      });
      f.api.admit.mockRejectedValueOnce(Error('refused'));
      f.api.status.mockResolvedValue({ ok: true, version: 2, phase: 'none', leaseId: null, operationId: null });
    },
    { fallback: 'admission_refused', code: 'native_voice_capacity' }
  ],
  [
    'refused helper start',
    (f) => f.bridge.startOwner.mockResolvedValueOnce({ ok: false, code: 'join-failed' }),
    { fallback: 'start_refused', code: 'join-failed' }
  ]
])('a %s during entry is reported', async (_name, arrange, expected) => {
  const f = await fixture();
  arrange(f);
  await f.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(await report()).toEqual(expected);
});

test('the first cause survives its consequences, is sent with the leave, and ends with the call', async () => {
  const f = await fixture();
  await f.start();
  await vi.advanceTimersByTimeAsync(0);
  f.event({ kind: 'transport', callId: leaseId, state: 'disconnected' });
  f.event({ kind: 'fault', callId: leaseId, code: 'helper-exited' });
  f.connectionState(false, 1);
  await vi.advanceTimersByTimeAsync(0);
  expect((await report())?.fallback).toBe('transport_disconnected');
  expect((await report())?.code).toBeUndefined();
  f.room.leaveRoom();
  expect(f.leave.mock.lastCall?.[0].nativeVoice?.fallback).toBe('transport_disconnected');
  await vi.advanceTimersByTimeAsync(0);
  expect(await report()).toBeUndefined();
});

test('a stop that fails with its reason is repeated without it before the browser opens', async () => {
  const f = await fixture();
  await f.start();
  f.bridge.stopWithReason.mockRejectedValueOnce(Error('bad-payload'));
  f.event({ kind: 'fault', callId: leaseId, code: 'helper-exited' });
  await vi.advanceTimersByTimeAsync(0);
  expect(f.bridge.stopWithReason).toHaveBeenCalledWith({ callId: leaseId, reason: 'helper_fault' });
  expect(f.bridge.stop).toHaveBeenCalledWith({ callId: leaseId });
  expect(f.browser).toHaveBeenCalledOnce();
});

const switched = 'Нативный звук недоступен. Голос переключён на браузер';
const openHint = 'Микрофон выключен: включите его кнопкой микрофона';
const pttHint = 'Микрофон выключен: отпустите клавишу Push-to-talk и нажмите снова';
const fault = (f: Awaited<ReturnType<typeof fixture>>) =>
  f.event({ kind: 'fault', callId: leaseId, code: 'helper-exited' });
function expectNotice(f: Awaited<ReturnType<typeof fixture>>, description?: string) {
  expect(f.toast.mock.calls).toEqual([[switched, description ? { description, duration: 8000 } : {}]]);
}

test.each<[string, (f: Awaited<ReturnType<typeof fixture>>) => unknown]>([
  ['a helper fault', fault],
  ['a helper stop', (f) => f.event({ kind: 'stopped', callId: leaseId })],
  [
    'a refused processing command',
    (f) => {
      f.bridge.setOwnerProcessing.mockResolvedValueOnce({ ok: false, code: 'bad-payload' });
      f.state.microphoneVolume = 50;
    }
  ]
])('%s that turns an open microphone off says so and how to turn it on', async (_name, fail) => {
  const f = await fixture();
  await f.start();
  await fail(f);
  await vi.advanceTimersByTimeAsync(0);
  expectNotice(f, openHint);
  expect(f.state.muted).toBe(true);
  expect(f.capture).not.toHaveBeenCalled();
});

test('processing refused during entry says the microphone was turned off', async () => {
  const f = await fixture();
  f.bridge.setOwnerProcessing.mockResolvedValueOnce({ ok: false, code: 'bad-payload' });
  await f.start();
  await vi.advanceTimersByTimeAsync(0);
  expectNotice(f, openHint);
});

test('a fault, a stop and a refused command arriving together make one notice', async () => {
  const f = await fixture();
  f.state.muted = true;
  await f.start();
  const mic = holdMic(f);
  f.controls.toggleMicrophoneMuted();
  fault(f);
  f.event({ kind: 'stopped', callId: leaseId });
  await mic.at(0).answer({ ok: false, code: 'device-lost' });
  await vi.advanceTimersByTimeAsync(0);
  expectNotice(f, openHint);
});

test.each(['muted', 'deafened', 'server muted', 'PTT up'] as const)(
  'a failure while %s does not claim to have turned the microphone off',
  async (mode) => {
    const f = await fixture();
    if (mode === 'PTT up') f.state.microphoneMode = 'push-to-talk';
    await f.start();
    if (mode === 'muted') f.controls.toggleMicrophoneMuted();
    if (mode === 'deafened') f.controls.toggleOutputMute();
    if (mode === 'server muted') f.snapshot('active', true, peerId, true);
    await vi.advanceTimersByTimeAsync(0);
    fault(f);
    await vi.advanceTimersByTimeAsync(0);
    expectNotice(f);
  }
);

test('a failure under a held PTT key asks for a new press, and that press opens the browser microphone', async () => {
  const f = await fixture();
  const { getUserMedia, publish, output } = installBrowserMedia(f);
  f.state.microphoneMode = 'push-to-talk';
  await f.start();
  expect(f.controls.beginPushToTalk(1)).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  fault(f);
  await vi.advanceTimersByTimeAsync(0);
  expectNotice(f, pttHint);
  expect(getUserMedia).not.toHaveBeenCalled();
  f.controls.endPushToTalk({ pressId: 1 });
  expect(f.controls.beginPushToTalk(2)).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(publish).toHaveBeenCalledOnce();
  expect(output.enabled).toBe(true);
});

test.each<[string, (f: Awaited<ReturnType<typeof fixture>>) => unknown]>([
  ['turned the microphone back on', (f) => f.controls.toggleMicrophoneMuted()],
  ['deafened', (f) => f.controls.toggleOutputMute()],
  ['been server muted', (f) => f.snapshot('active', true, peerId, true)]
])('no hint is given once the user has %s during the handover', async (_name, act) => {
  const f = await fixture();
  await f.start();
  let release = () => {};
  f.api.lease.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve({ ok: true, version: 2, leaseId, expiresAt: Date.now() });
      })
  );
  fault(f);
  await vi.advanceTimersByTimeAsync(0);
  await act(f);
  release();
  await vi.advanceTimersByTimeAsync(0);
  expectNotice(f);
});

test('leaving before the handover finishes says nothing', async () => {
  const f = await fixture();
  await f.start();
  fault(f);
  f.room.leaveRoom();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.toast).not.toHaveBeenCalled();
});

test('a transport loss leaves the microphone as it was and gives no hint', async () => {
  const f = await fixture();
  await f.start();
  f.event({ kind: 'transport', callId: leaseId, state: 'disconnected' });
  await vi.advanceTimersByTimeAsync(0);
  expectNotice(f);
  expect(f.state.muted).toBe(false);
});
