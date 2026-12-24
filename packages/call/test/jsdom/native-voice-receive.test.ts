import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import type { NativeVoiceBridge, NativeVoiceEvent } from '@voiceroom/call/engine/desktop-capabilities';
import type { NativeVoiceAdmission } from '@voiceroom/shared/contracts/admission';
import type * as RoomRecovery from '@voiceroom/call/engine/recovery/room-recovery';
import {
  fakeParticipant,
  fakePublication,
  loadLiveKitHarness
} from '../../../../apps/web/test/helpers/livekit-harness';
import { defined } from '../../../../apps/web/test/helpers/assert';
import { FakeMediaStream, FakeMediaStreamTrack } from '../../../../apps/web/test/helpers/fake-media';

const capability = { version: 1, stage: 'receive', generation: 'a'.repeat(32) } as const;
const ROOM_ID = 'voice-room';
const SESSION_TOKEN = 'session-token';
const flush = () => vi.advanceTimersByTimeAsync(0);
type UpdateResult = Awaited<ReturnType<NativeVoiceBridge['update']>>;

function stubVoicePlayback() {
  vi.stubGlobal('MediaStream', FakeMediaStream);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  const node = () => ({ connect() {}, disconnect() {} });
  class FakeAudioContext {
    state = 'running';
    currentTime = 0;
    destination = node();
    createGain() {
      return { ...node(), gain: { value: 1, cancelScheduledValues() {}, setValueAtTime() {} } };
    }
    createDynamicsCompressor() {
      return { ...node(), threshold: {}, knee: {}, ratio: {}, attack: {}, release: {} };
    }
    createMediaStreamSource = node;
    createAnalyser() {
      return { ...node(), frequencyBinCount: 0 };
    }
    async resume() {}
  }
  vi.stubGlobal('AudioContext', FakeAudioContext);
}

type BridgeEvent = NativeVoiceEvent extends infer Event
  ? Event extends { callId: string }
    ? Omit<Event, 'callId'>
    : never
  : never;

function desktopBridge(minor: number) {
  const listeners = new Set<(event: NativeVoiceEvent) => void>();
  const bridge = {
    getCapability: vi.fn<NativeVoiceBridge['getCapability']>(async () => ({
      available: true,
      protocol: { major: 1, minor }
    })),
    listOutputs: vi.fn<NativeVoiceBridge['listOutputs']>(async () => []),
    start: vi.fn<NativeVoiceBridge['start']>(async () => ({ ok: true })),
    update: vi.fn<NativeVoiceBridge['update']>(async () => ({ ok: true })),
    stop: vi.fn<NativeVoiceBridge['stop']>(async () => {}),
    onEvent: vi.fn<NativeVoiceBridge['onEvent']>((handler) => {
      listeners.add(handler);
      return () => listeners.delete(handler);
    })
  } satisfies NativeVoiceBridge;
  const emit = (event: BridgeEvent, callId = defined(bridge.start.mock.lastCall, 'helper start')[0].callId) => {
    for (const listener of listeners) listener({ ...event, callId });
  };
  const stats = (totalSamplesReceived: number, fields: Partial<Extract<BridgeEvent, { kind: 'stats' }>> = {}) =>
    emit({
      kind: 'stats',
      at: Date.now(),
      totalSamplesReceived,
      jitterBufferDelaySeconds: 0,
      jitterBufferEmittedCount: totalSamplesReceived,
      concealedSamples: 0,
      concealmentEvents: 0,
      packetsLost: 0,
      rttSeconds: null,
      ...fields
    });
  return { bridge, emit, stats };
}

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function loadReceive(minor = 0, requestReplacement?: () => Promise<boolean> | null) {
  vi.useFakeTimers();
  stubVoicePlayback();
  const desktop = desktopBridge(minor);
  const mediaStreamTrack = new FakeMediaStreamTrack('browser-mic', 'audio');
  const track = { mediaStreamTrack, mediaStream: new MediaStream([mediaStreamTrack]) };
  const microphone = fakePublication('microphone', { trackSid: 'mic-original', track, isSubscribed: true });
  const screenAudio = fakePublication('screen-audio');
  const remote = fakeParticipant('peer-remote', [microphone.publication, screenAudio.publication]);
  const lk = await loadLiveKitHarness({
    autoResolveClient: true,
    realVoicePlayback: true,
    stubPresence: true,
    ...(requestReplacement && { requestReplacement }),
    onConnect(room) {
      room.remoteParticipants.set(remote.identity, remote);
    }
  });
  const { getCallPorts } = await import('@voiceroom/call/engine/ports');
  const ports = getCallPorts();
  const preferences = new Map<string, string>();
  ports.storage = {
    read: (key) => preferences.get(key) ?? null,
    write: (key, value) => preferences.set(key, value),
    remove: (key) => preferences.delete(key)
  };
  const identity = vi.spyOn(ports.identity, 'current').mockReturnValue({ kind: 'account', profile: null });
  const admission: NativeVoiceAdmission = {
    ok: true,
    version: 1,
    generation: capability.generation,
    identity: `self#voice.${'c'.repeat(32)}`,
    expiresAt: Date.now() + 60_000,
    room: 'media-room',
    token: 'private-companion-token',
    ttlSeconds: 60,
    url: 'wss://admission.invalid'
  };
  const admit = vi.spyOn(ports.transport, 'requestNativeVoiceAdmission').mockResolvedValue(admission);
  const logger = { ...ports.diagnostics.logger('test'), info: vi.fn(), warn: vi.fn() };
  vi.spyOn(ports.diagnostics, 'logger').mockReturnValue(logger);
  vi.stubGlobal('voiceRoomDesktopNativeVoice', desktop.bridge);
  Object.assign(lk.state, {
    roomId: ROOM_ID,
    sessionToken: SESSION_TOKEN,
    outputDeviceId: '',
    localAppAudioSuppressed: false,
    viewedScreenPeerId: remote.identity,
    localNetwork: {},
    localScreenPublications: new Map<string, unknown>()
  });
  expect(await lk.service.connectLiveKitRoom('Local')).toBe(true);
  lk.state.joined = true;
  onTestFinished(async () => {
    await lk.service.disconnectLiveKitRoom();
    for (const peer of lk.state.peers.values()) {
      for (const audio of peer.audioElements?.values() ?? []) audio.remove();
    }
  });
  const receiver = await import('@voiceroom/call/engine/services/native-voice-receive');
  const settings = await import('@voiceroom/call/engine/core/settings');
  const bus = await import('@voiceroom/call/engine/services/audio-bus');
  const { toggleOutputMute } = await import('@voiceroom/call/engine/ui/controls');
  const room = defined(lk.rooms[0], 'browser room');
  room.emit('TrackSubscribed', track, microphone.publication, remote);
  await flush();
  const peer = defined(lk.state.peers.get(remote.identity), 'remote peer');
  const elements = defined(peer.audioElements, 'remote voice elements');
  const start = async () => {
    receiver.setNativeVoiceCapability(capability);
    await flush();
    if (desktop.bridge.start.mock.calls.length === 1) desktop.emit({ kind: 'transport', state: 'connected' });
  };
  const probe = async () => {
    desktop.emit({ kind: 'media-ready' });
    desktop.stats(0);
    desktop.stats(24_000);
    await flush();
  };
  const confirm = async () => {
    await vi.advanceTimersByTimeAsync(1_000);
    desktop.stats(48_000);
    await vi.advanceTimersByTimeAsync(100);
  };
  const activate = async () => {
    await start();
    await probe();
    await confirm();
    expect(desktop.bridge.start.mock.lastCall?.[0].tracks).toEqual(['mic-original']);
    expect(receiver.isNativeVoiceReceiving()).toBe(true);
    expect(microphone.calls.enabled).toEqual([false]);
  };
  return {
    ...desktop,
    ...lk,
    admission,
    admit,
    activate,
    probe,
    confirm,
    bus,
    elements,
    identity,
    logger,
    microphone,
    peer,
    ports,
    receiver,
    remote,
    room,
    screenAudio,
    settings,
    start,
    toggleOutputMute
  };
}

test('handoff waits for unmute and confirms growth before removing Chromium microphone elements and meters', async () => {
  const call = await loadReceive();
  const { elements, peer } = call;
  const audio = defined(elements.get('browser-mic'), 'browser microphone element');
  const meter = defined(peer.meter, 'browser microphone meter');
  const unmute = Promise.withResolvers<UpdateResult>();
  call.bridge.update.mockReturnValueOnce(unmute.promise);
  await call.start();
  expect(call.admit).toHaveBeenCalledWith({
    version: 1,
    roomId: 'voice-room',
    peerId: 'self',
    sessionToken: 'session-token',
    generation: capability.generation
  });
  const start = defined(call.bridge.start.mock.lastCall, 'helper start')[0];
  expect(start.callId).toBeTruthy();
  expect(start).toEqual({
    callId: start.callId,
    tracks: ['mic-original'],
    outputDeviceId: null,
    muted: true,
    url: call.admission.url,
    token: call.admission.token
  });
  call.emit({ kind: 'media-ready' }, 'old-call');
  call.stats(0);
  await flush();
  expect(call.microphone.calls.subscribed).toEqual([true]);
  expect(call.microphone.calls.enabled).toEqual([]);
  call.emit({ kind: 'media-ready' });
  await flush();
  expect(call.microphone.calls.subscribed).toEqual([true]);
  expect(elements.size).toBe(1);
  call.stats(960);
  await flush();
  expect(call.bridge.update).toHaveBeenCalledWith({ callId: start.callId, muted: false });
  expect(audio.muted).toBe(false);
  expect(peer.meter).toBe(meter);
  expect(call.microphone.calls.enabled).toEqual([]);
  call.stats(1_920); // A sample before the acknowledgment cannot confirm playout.
  unmute.resolve({ ok: true });
  await flush();
  expect(audio.muted).toBe(true);
  expect(elements.get('browser-mic')).toBe(audio);
  expect(peer.meter).toBe(meter);
  expect(call.microphone.calls.enabled).toEqual([]);
  await vi.advanceTimersByTimeAsync(1_000);
  call.stats(2_880);
  expect(call.microphone.calls.enabled).toEqual([]);
  await vi.advanceTimersByTimeAsync(100);
  expect(call.microphone.calls.subscribed).toEqual([true]);
  expect(call.microphone.calls.enabled).toEqual([false]);
  expect(call.screenAudio.calls.subscribed).toEqual([true]);
  expect(call.screenAudio.calls.enabled).toEqual([]);
  expect(elements.size).toBe(0);
  expect(peer.meter).toBeNull();
});

test('only eligible canonical remote mic SIDs follow publish, republish, mute, join and leave', async () => {
  const call = await loadReceive();
  const self = fakeParticipant('self', [fakePublication('microphone', { trackSid: 'mic-self' }).publication]);
  call.syncParticipant(self);
  const hidden = fakeParticipant(call.admission.identity, [
    fakePublication('microphone', { trackSid: 'mic-hidden' }).publication
  ]);
  call.syncParticipant(hidden);
  await call.activate();
  expect(call.bridge.start.mock.lastCall?.[0].tracks).toEqual(['mic-original']);

  const second = fakePublication('microphone', { trackSid: 'mic-second' });
  const newPeer = fakeParticipant('peer-second', [second.publication]);
  call.room.remoteParticipants.set(newPeer.identity, newPeer);
  call.room.emit('ParticipantConnected', newPeer);
  await flush();
  expect(call.bridge.update.mock.lastCall?.[0].tracks).toEqual(['mic-original', 'mic-second']);
  expect(second.calls.subscribed).toEqual([true]);
  expect(second.calls.enabled).toEqual([false]);

  second.publication.isMuted = true;
  call.room.emit('TrackMuted', second.publication, newPeer);
  await flush();
  expect(call.bridge.update.mock.lastCall?.[0].tracks).toEqual(['mic-original']);
  second.publication.isMuted = false;
  call.room.emit('TrackUnmuted', second.publication, newPeer);
  await flush();
  expect(call.bridge.update.mock.lastCall?.[0].tracks).toEqual(['mic-original', 'mic-second']);

  call.remote.trackPublications.delete(call.microphone.publication.trackSid);
  call.room.emit('TrackUnpublished', call.microphone.publication, call.remote);
  await flush();
  expect(call.bridge.update.mock.lastCall?.[0].tracks).toEqual(['mic-second']);
  const replacement = fakePublication('microphone', { trackSid: 'mic-republished' });
  call.remote.trackPublications.set(replacement.publication.trackSid, replacement.publication);
  call.room.emit('TrackPublished', replacement.publication, call.remote);
  await flush();
  expect(call.bridge.update.mock.lastCall?.[0].tracks).toEqual(['mic-republished', 'mic-second']);

  call.room.remoteParticipants.delete(newPeer.identity);
  call.room.emit('ParticipantDisconnected', newPeer);
  await flush();
  expect(call.bridge.update.mock.lastCall?.[0].tracks).toEqual(['mic-republished']);
  call.settings.storeParticipantAudioPreference('peer:peer-remote', { muted: true });
  call.receiver.syncNativeVoiceReceive();
  await flush();
  expect(call.bridge.update.mock.lastCall?.[0].tracks).toEqual([]);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(call.bridge.stop).not.toHaveBeenCalled();
});

test('emitted samples qualify the handoff even if the SDK leaves received samples at zero', async () => {
  const call = await loadReceive();
  await call.start();
  call.stats(0);
  call.stats(0, { jitterBufferEmittedCount: 960 });
  await flush();
  expect(call.microphone.calls.enabled).toEqual([]);
  call.emit({ kind: 'media-ready' });
  await flush();
  expect(call.bridge.update.mock.lastCall?.[0].muted).toBe(false);
  await vi.advanceTimersByTimeAsync(1_000);
  call.stats(0, { jitterBufferEmittedCount: 1_920 });
  await vi.advanceTimersByTimeAsync(100);
  expect(call.microphone.calls.enabled).toEqual([false]);
});

test.each(['disconnected', 'reconnecting'] as const)(
  'a %s transport before start acknowledgment invalidates the entire probe',
  async (state) => {
    const call = await loadReceive();
    const starting = Promise.withResolvers<UpdateResult>();
    call.bridge.start.mockReturnValueOnce(starting.promise);
    await call.start();
    await call.probe();
    call.emit({ kind: 'transport', state });
    call.emit({ kind: 'media-ready' });
    call.stats(36_000);
    starting.resolve({ ok: true });
    await flush();
    expect(call.bridge.update).not.toHaveBeenCalled();
    expect(call.elements.get('browser-mic')?.muted).toBe(false);

    call.emit({ kind: 'transport', state: 'connected' });
    call.emit({ kind: 'media-ready' });
    call.stats(36_000);
    await flush();
    expect(call.bridge.update).not.toHaveBeenCalled();
    call.stats(48_000);
    await flush();
    expect(call.bridge.update.mock.lastCall?.[0].muted).toBe(false);
  }
);

test.each(['refusal', 'timeout'] as const)(
  'native unmute %s leaves Chromium audible and falls back',
  async (failure) => {
    const call = await loadReceive();
    const unmute = Promise.withResolvers<UpdateResult>();
    call.bridge.update.mockReturnValueOnce(unmute.promise);
    await call.start();
    await call.probe();
    const audio = defined(call.elements.get('browser-mic'), 'browser microphone element');
    if (failure === 'refusal') unmute.resolve({ ok: false, code: 'device_error' });
    await vi.advanceTimersByTimeAsync(1_100);
    expect(audio.muted).toBe(false);
    expect(call.microphone.calls.enabled).toEqual([]);
    expect(call.bridge.stop).toHaveBeenCalledTimes(1);
    await call.start();
    expect(call.admit).toHaveBeenCalledTimes(1);
  }
);

test.each([false, true])(
  'stalled confirmation restores browser audio before stop even with earlier growth (%s)',
  async (grew) => {
    const call = await loadReceive();
    const stopping = Promise.withResolvers<void>();
    call.bridge.stop.mockReturnValueOnce(stopping.promise);
    const audio = defined(call.elements.get('browser-mic'), 'browser microphone element');
    const meter = defined(call.peer.meter, 'browser microphone meter');
    await call.start();
    await call.probe();
    expect(audio.muted).toBe(true);
    const samples = grew ? 36_000 : 24_000;
    await vi.advanceTimersByTimeAsync(500);
    call.stats(samples);
    await vi.advanceTimersByTimeAsync(500);
    call.stats(samples);
    await vi.advanceTimersByTimeAsync(100);
    expect(call.bridge.stop).toHaveBeenCalledTimes(1);
    expect(call.elements.get('browser-mic')).toBe(audio);
    expect(audio.muted).toBe(false);
    expect(call.peer.meter).toBe(meter);
    expect(call.microphone.calls.enabled).toEqual([]);
    await call.start();
    expect(call.admit).toHaveBeenCalledTimes(1);
    stopping.resolve();
  }
);

test('transport loss during confirmation restores browser playback without waiting for the confirmation timer', async () => {
  const call = await loadReceive();
  const audio = defined(call.elements.get('browser-mic'), 'browser microphone element');
  await call.start();
  await call.probe();
  expect(audio.muted).toBe(true);
  call.emit({ kind: 'transport', state: 'reconnecting' });
  expect(audio.muted).toBe(false);
  expect(call.bridge.stop).toHaveBeenCalledTimes(1);
  expect(call.microphone.calls.enabled).toEqual([]);
});

test('deafen sends helper mute while a device switch is waiting and the device update preserves mute', async () => {
  const call = await loadReceive();
  await call.activate();
  const device = { kind: 'audiooutput', deviceId: 'browser-id', label: 'Headset (USB)' };
  const outputs = Promise.withResolvers<Awaited<ReturnType<NativeVoiceBridge['listOutputs']>>>();
  vi.stubGlobal('navigator', { mediaDevices: { enumerateDevices: async () => [device] } });
  call.bridge.listOutputs.mockReturnValueOnce(outputs.promise);
  const switchOutput = call.bus.setOutputDevice(device.deviceId);
  expect(call.bridge.listOutputs).toHaveBeenCalledTimes(1);
  call.toggleOutputMute();
  const { callId } = defined(call.bridge.start.mock.lastCall, 'helper start')[0];
  expect(call.bridge.update.mock.lastCall?.[0]).toEqual({ callId, muted: true });
  outputs.resolve([{ id: 'wasapi-id', name: device.label, isDefault: false }]);
  await switchOutput;
  await flush();
  expect(call.bridge.update.mock.calls.map(([change]) => change)).toEqual([
    { callId, muted: false },
    { callId, muted: true },
    { callId, outputDeviceId: 'wasapi-id' }
  ]);
  expect(call.receiver.isNativeVoiceReceiving()).toBe(true);
});

test('deafen preempts an in-flight unmute and a late acknowledgment cannot take over browser playback', async () => {
  const call = await loadReceive();
  const audio = defined(call.elements.get('browser-mic'), 'browser microphone element');
  const unmute = Promise.withResolvers<UpdateResult>();
  call.bridge.update.mockReturnValueOnce(unmute.promise);
  await call.start();
  await call.probe();
  const { callId } = defined(call.bridge.start.mock.lastCall, 'helper start')[0];
  expect(call.bridge.update.mock.lastCall?.[0]).toEqual({ callId, muted: false });
  call.toggleOutputMute();
  expect(call.bridge.update.mock.lastCall?.[0]).toEqual({ callId, muted: true });
  expect(call.bridge.stop).toHaveBeenCalledWith({ callId });
  unmute.resolve({ ok: true });
  await call.confirm();
  expect(call.bridge.update).toHaveBeenCalledTimes(2);
  expect(call.microphone.calls.enabled).toEqual([]);
  expect(call.elements.get('browser-mic')).toBe(audio);
  expect(audio.muted).toBe(true);
  call.toggleOutputMute();
  expect(audio.muted).toBe(false);
});

test('native handoff and undeafen seed canonical speaking rings without another LiveKit speaker event', async () => {
  const call = await loadReceive();
  const { peer } = call;
  const self = { id: 'self', speaking: false };
  call.state.self = self;
  call.state.peers.set(self.id, self);
  const identity = `${peer.id}#voice.${'b'.repeat(32)}`;
  call.receiver.setNativeVoiceCompanions({ version: 1, companions: [{ identity, peerId: peer.id }] });
  call.room.activeSpeakers = [{ identity }, { identity: self.id }];
  call.room.emit('ActiveSpeakersChanged', call.room.activeSpeakers);
  await call.activate();
  expect(peer.speaking).toBe(true);
  expect(self.speaking).toBe(false);
  call.toggleOutputMute();
  await flush();
  expect(peer.speaking).toBe(false);
  expect(call.bridge.update.mock.lastCall?.[0].muted).toBe(true);
  call.toggleOutputMute();
  await flush();
  expect(peer.speaking).toBe(true);
  expect(call.bridge.update.mock.lastCall?.[0].muted).toBe(false);
  expect(call.microphone.calls.subscribed).toEqual([true]);
  expect(call.microphone.calls.enabled).toEqual([false]);
});

test.each(['off', 'internal-join', 'missing-bridge', 'guest'] as const)(
  '%s leaves Chromium subscribed and skips companion admission',
  async (condition) => {
    const call = await loadReceive();
    if (condition === 'missing-bridge') vi.stubGlobal('voiceRoomDesktopNativeVoice', undefined);
    if (condition === 'guest') {
      call.identity.mockReturnValue({ kind: 'guest', profile: null });
    }
    call.receiver.setNativeVoiceCapability({
      ...capability,
      stage: condition === 'off' || condition === 'internal-join' ? condition : 'receive'
    });
    await flush();
    expect(call.admit).not.toHaveBeenCalled();
    expect(call.bridge.getCapability).not.toHaveBeenCalled();
    expect(call.microphone.calls.subscribed).toEqual([true]);
    expect(call.microphone.calls.enabled).toEqual([]);
  }
);

type FallbackTrigger = (call: Awaited<ReturnType<typeof loadReceive>>) => void | Promise<void>;
const fallbackCases: Array<[string, FallbackTrigger]> = [
  ['helper_fault', (call) => call.emit({ kind: 'fault', code: 'endpoint_lost' })],
  ['helper_stopped', (call) => call.emit({ kind: 'stopped' })],
  [
    'transport_disconnected',
    async (call) => {
      call.emit({ kind: 'transport', state: 'disconnected' });
      await vi.advanceTimersByTimeAsync(3_000);
      expect(call.bridge.stop).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
    }
  ],
  [
    'stats_stalled',
    async (call) => {
      await vi.advanceTimersByTimeAsync(3_900);
      call.stats(48_000);
      expect(call.bridge.stop).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
    }
  ],
  ['admission_revoked', (call) => call.receiver.setNativeVoiceCapability({ ...capability, stage: 'off' })],
  [
    'unsupported_volume',
    (call) => {
      call.settings.persistMasterVolume(80);
      call.bus.syncAudioBusSettings();
    }
  ],
  [
    'unsupported_volume',
    (call) => {
      call.settings.storeParticipantAudioPreference('peer:peer-remote', { volume: 1.5 });
      call.receiver.syncNativeVoiceReceive();
    }
  ],
  [
    'unsupported_output',
    (call) => {
      call.state.outputDeviceId = 'missing';
      call.receiver.syncNativeVoiceReceive({ devicesChanged: true });
    }
  ]
];
test.each(fallbackCases)('%s restores only browser voices and remains sticky', async (reason, trigger) => {
  const call = await loadReceive();
  await call.activate();
  const triggered = trigger(call);
  if (triggered) await triggered;
  await flush();
  expect(call.microphone.calls.subscribed).toEqual([true]);
  expect(call.microphone.calls.enabled).toEqual([false, true]);
  expect(call.screenAudio.calls.subscribed).toEqual([true]);
  expect(call.bridge.stop).toHaveBeenCalledWith({ callId: call.bridge.start.mock.lastCall?.[0].callId });
  expect(call.logger.warn).toHaveBeenCalledWith('native receive fallback', expect.objectContaining({ reason }));
  await call.start();
  expect(call.admit).toHaveBeenCalledTimes(1);
});

test('a helper that is subscribing again holds the stall watchdog, within a bound', async () => {
  const call = await loadReceive();
  await call.activate();
  // Silence while the subscription is recovered, then audio again.
  for (let second = 0; second < 8; second++) {
    await vi.advanceTimersByTimeAsync(1_000);
    call.stats(48_000, { recoveringTracks: 1 });
  }
  await vi.advanceTimersByTimeAsync(1_000);
  call.stats(96_000);
  expect(call.bridge.stop).not.toHaveBeenCalled();
  // A helper that never finishes cannot hold it for ever.
  for (let second = 0; second < 17; second++) {
    await vi.advanceTimersByTimeAsync(1_000);
    call.stats(96_000, { recoveringTracks: 1 });
  }
  await flush();
  expect(call.bridge.stop).toHaveBeenCalledOnce();
  expect(call.receiver.nativeVoiceTelemetryForReport()).toMatchObject({ fallback: 'stats_stalled' });
});

test('a lost subscription is reported under the helper code', async () => {
  const call = await loadReceive();
  await call.activate();
  call.emit({ kind: 'fault', code: 'subscription-lost' });
  await flush();
  expect(call.receiver.nativeVoiceTelemetryForReport()).toMatchObject({
    fallback: 'helper_fault',
    code: 'subscription-lost'
  });
});

test('expiry keeps the same call and restores browser audio even with healthy media', async () => {
  const call = await loadReceive();
  call.admit.mockResolvedValue({ ...call.admission, expiresAt: Date.now() + 2_000 });
  await call.activate();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(call.logger.warn).toHaveBeenCalledWith('native receive fallback', { reason: 'admission_expired' });
  expect(call.microphone.calls.subscribed).toEqual([true]);
  expect(call.microphone.calls.enabled).toEqual([false, true]);
  expect(call.room.disconnected).toBe(false);
});

test('realtime policy revocation stops only the current helper and restores Chromium within its stop timeout', async () => {
  const call = await loadReceive(2);
  await call.activate();
  call.bridge.stop.mockReturnValueOnce(new Promise(() => {}));
  const { createVoiceEventHandler } = await import('@voiceroom/call/engine/room/voice-events');
  const { mapWebCallEvent } = await import('@/features/room/adapters/web-call-transport');
  const handle = createVoiceEventHandler({
    leaveRoom: vi.fn(),
    showModeration: vi.fn(),
    showElsewhere: vi.fn(),
    showNotFound: vi.fn()
  });
  const dispatch = async (roomId: string, generation: string) =>
    handle(
      defined(
        mapWebCallEvent({
          type: 'room.native_voice.updated',
          payload: { roomId, version: 1, stage: 'off', generation }
        }),
        'mapped native voice policy update'
      )
    );

  await dispatch('another-room', capability.generation);
  await dispatch(ROOM_ID, 'b'.repeat(32));
  expect(call.bridge.stop).not.toHaveBeenCalled();
  await dispatch(ROOM_ID, capability.generation);
  await flush();
  expect(call.bridge.stop).toHaveBeenCalledExactlyOnceWith({ callId: call.bridge.start.mock.lastCall?.[0].callId });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(call.microphone.calls.enabled).toEqual([false, true]);
  expect(call.receiver.isNativeVoiceReceiving()).toBe(false);
  expect(call.receiver.nativeVoiceTelemetryForReport()?.fallback).toBe('admission_revoked');
  expect(call.room.disconnected).toBe(false);
});

test('renews each 20 seconds through the original expiry and falls back once renewal is refused', async () => {
  const call = await loadReceive(2);
  const leaseId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  call.admit.mockResolvedValue({ ...call.admission, leaseId });
  const renew = vi.spyOn(call.ports.transport, 'renewNativeVoiceLease').mockImplementation(async () => ({
    ok: true,
    version: 1,
    leaseId,
    expiresAt: Date.now() + 60_000,
    token: 'refreshed-companion-token'
  }));
  await call.activate();
  let samples = 48_000;
  const play = async (ms: number) => {
    while (ms > 0) {
      const elapsed = Math.min(ms, 1_000);
      await vi.advanceTimersByTimeAsync(elapsed);
      samples += elapsed * 48;
      call.stats(samples);
      ms -= elapsed;
    }
  };
  await play(18_899);
  expect(renew).not.toHaveBeenCalled();
  await play(1);
  expect(renew).toHaveBeenCalledExactlyOnceWith(
    { ...defined(call.admit.mock.lastCall, 'original roster binding')[0], leaseId },
    expect.any(AbortSignal)
  );
  await play(45_000);
  expect(renew).toHaveBeenCalledTimes(3);
  expect(call.receiver.isNativeVoiceReceiving()).toBe(true);
  expect(call.bridge.start).toHaveBeenCalledTimes(1);
  expect(call.bridge.update).toHaveBeenCalledExactlyOnceWith({
    callId: call.bridge.start.mock.lastCall?.[0].callId,
    muted: false
  });

  renew.mockRejectedValue(call.refusal('Forbidden', 'native_voice_stale', 409));
  await play(15_000);
  expect(call.logger.warn).toHaveBeenCalledWith('native receive fallback', {
    reason: 'admission_refused',
    code: 'native_voice_stale'
  });
  expect(call.microphone.calls.enabled).toEqual([false, true]);
  expect(call.screenAudio.calls.subscribed).toEqual([true]);
  expect(call.bridge.stop).toHaveBeenCalledTimes(1);
  expect(call.room.disconnected).toBe(false);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(renew).toHaveBeenCalledTimes(4);
});

const renewableLeaseId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

test('a renewal carrying a different lease id is refused immediately', async () => {
  const call = await loadReceive(2);
  call.microphone.publication.isMuted = true;
  call.admit.mockResolvedValue({ ...call.admission, leaseId: renewableLeaseId });
  const renew = vi.spyOn(call.ports.transport, 'renewNativeVoiceLease').mockImplementation(async () => ({
    ok: true,
    version: 1,
    leaseId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    expiresAt: Date.now() + 60_000,
    token: 'different-lease'
  }));
  await call.start();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(call.receiver.nativeVoiceTelemetryForReport()?.fallback).toBe('admission_refused');
  expect(call.bridge.stop).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(40_000);
  expect(renew).toHaveBeenCalledTimes(1);
});

test('a ten-second renewal timeout retries after two seconds and preserves native playback', async () => {
  const call = await loadReceive(2);
  call.admit.mockResolvedValue({ ...call.admission, leaseId: renewableLeaseId });
  const renew = vi
    .spyOn(call.ports.transport, 'renewNativeVoiceLease')
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          setTimeout(() => reject(new DOMException('Timed out', 'TimeoutError')), 10_000);
        })
    )
    .mockImplementation(async () => ({
      ok: true,
      version: 1,
      leaseId: renewableLeaseId,
      expiresAt: Date.now() + 60_000,
      token: 'renewed'
    }));
  await call.activate();
  let samples = 48_000;
  const play = async (ms: number) => {
    for (let remaining = ms; remaining > 0;) {
      const elapsed = Math.min(1_000, remaining);
      await vi.advanceTimersByTimeAsync(elapsed);
      call.stats((samples += elapsed * 48));
      remaining -= elapsed;
    }
  };
  await play(30_899);
  expect(renew).toHaveBeenCalledTimes(1);
  expect(call.receiver.isNativeVoiceReceiving()).toBe(true);
  await play(1);
  expect(renew).toHaveBeenCalledTimes(2);
  await play(30_000);
  expect(call.receiver.isNativeVoiceReceiving()).toBe(true);
  expect(call.bridge.stop).not.toHaveBeenCalled();
  expect(call.receiver.nativeVoiceTelemetryForReport()?.fallback).toBeUndefined();
});

async function recoverRoom(call: Awaited<ReturnType<typeof loadReceive>>) {
  const recovery = await vi.importActual<typeof RoomRecovery>('@voiceroom/call/engine/recovery/room-recovery');
  Object.assign(call.state, { voiceConnection: 'connected' });
  const connected = vi.spyOn(call.ports.transport.realtime, 'isConnected').mockReturnValue(true);
  const snapshot = (appEpoch: number) =>
    recovery.notifyRoomSnapshotApplied({ appEpoch, active: true, hasLocalPeer: true });
  recovery.startRoomRecovery(1, true, call.receiver.resumeNativeVoiceAfterReconnect);
  recovery.notifyLiveKitReconciled();
  snapshot(1);
  onTestFinished(() => recovery.cancelRoomRecovery());
  return { recovery, snapshot, connected };
}

test('network renewal failures back off to expiry and reconnects allow at most three re-admissions per stay', async () => {
  const call = await loadReceive(2);
  call.admit.mockImplementation(async () => ({
    ...call.admission,
    expiresAt: Date.now() + 60_000,
    leaseId: renewableLeaseId
  }));
  const renew = vi
    .spyOn(call.ports.transport, 'renewNativeVoiceLease')
    .mockRejectedValue(call.refusal('No response', 'unavailable', 0));
  call.microphone.publication.isMuted = true;
  const { recovery, snapshot, connected } = await recoverRoom(call);
  call.receiver.setNativeVoiceCapability(capability);
  await flush();
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    expect(call.admit).toHaveBeenCalledTimes(attempt);
    connected.mockReturnValue(false);
    recovery.notifyRoomAppConnection(false, attempt);
    recovery.notifyLiveKitReconnecting();
    await vi.advanceTimersByTimeAsync(59_999);
    expect(call.bridge.stop).toHaveBeenCalledTimes(attempt - 1);
    expect(renew).toHaveBeenCalledTimes(attempt * 5);
    await vi.advanceTimersByTimeAsync(1);
    expect(call.bridge.stop).toHaveBeenCalledTimes(attempt);
    expect(call.receiver.nativeVoiceTelemetryForReport()?.fallback).toBe('renewal_unreachable');
    connected.mockReturnValue(true);
    recovery.notifyRoomAppConnection(true, attempt + 1);
    snapshot(attempt + 1);
    await flush();
    expect(call.admit).toHaveBeenCalledTimes(attempt);
    recovery.notifyLiveKitReconciled();
    await flush();
  }
  expect(call.admit).toHaveBeenCalledTimes(4);
  expect(call.bridge.start).toHaveBeenCalledTimes(4);
});

test('a media-region change stops the old helper and re-admits after the replacement commits', async () => {
  let requestReplacement = (): Promise<boolean> | null => null;
  const call = await loadReceive(2, () => requestReplacement());
  vi.spyOn(call.ports.transport.realtime, 'requestResync').mockReturnValue(true);
  const { recovery, snapshot } = await recoverRoom(call);
  recovery.setRoomRecoveryLiveKitAdapter({ attemptFreshReplacement: call.service.attemptFreshLiveKitReplacement });
  requestReplacement = recovery.requestLiveKitReplacement;
  await call.activate();
  const oldCallId = call.bridge.start.mock.lastCall?.[0].callId;
  call.admit.mockResolvedValue({ ...call.admission, room: 'media-room~1', token: 'replacement-token' });
  const { applyRoomMediaRegion } = await import('@voiceroom/call/engine/room/lifecycle');
  applyRoomMediaRegion({ roomId: ROOM_ID, region: 'moscow', revision: 1 }, true);
  await flush();
  expect(call.bridge.stop).toHaveBeenCalledExactlyOnceWith({ callId: oldCallId });
  expect(call.admit).toHaveBeenCalledTimes(1);
  expect(call.receiver.isNativeVoiceReceiving()).toBe(false);
  snapshot(1);
  await flush();
  expect(call.state.livekitRoom).toBe(call.rooms[1]);
  expect(call.admit).toHaveBeenCalledTimes(2);
  expect(call.bridge.start.mock.lastCall?.[0]).toEqual(expect.objectContaining({ token: 'replacement-token' }));
  expect(call.receiver.nativeVoiceTelemetryForReport()?.fallback).toBeUndefined();
});

test('leaving cancels an in-flight renewal and ignores its late response', async () => {
  const call = await loadReceive(2);
  const leaseId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  call.admit.mockResolvedValue({ ...call.admission, leaseId });
  const renew = vi.spyOn(call.ports.transport, 'renewNativeVoiceLease');
  const response = Promise.withResolvers<Awaited<ReturnType<typeof renew>>>();
  renew.mockReturnValue(response.promise);
  await call.start();
  // An empty native probe has no media stats timer, and still owns its admission.
  call.microphone.publication.isMuted = true;
  call.receiver.syncNativeVoiceReceive();
  await vi.advanceTimersByTimeAsync(20_000);
  const [, signal] = defined(renew.mock.lastCall, 'in-flight renewal');
  call.receiver.resetNativeVoiceReceive();
  expect(signal.aborted).toBe(true);
  response.resolve({ ok: true, version: 1, leaseId, expiresAt: Date.now() + 60_000, token: 'renewed' });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(renew).toHaveBeenCalledTimes(1);
  expect(call.logger.warn).not.toHaveBeenCalledWith('native receive fallback', expect.anything());
});

test('a recovering helper can resume before the disconnect deadline', async () => {
  const call = await loadReceive();
  await call.activate();
  call.emit({ kind: 'transport', state: 'disconnected' });
  await vi.advanceTimersByTimeAsync(2_500);
  call.emit({ kind: 'transport', state: 'connected' });
  call.stats(50_000);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(call.bridge.stop).not.toHaveBeenCalled();
  expect(call.microphone.calls.enabled).toEqual([false]);
});

test('an unsupported device restores browser forwarding after the helper stops', async () => {
  const call = await loadReceive();
  await call.activate();
  const stopping = Promise.withResolvers<void>();
  call.bridge.stop.mockReturnValue(stopping.promise);
  call.emit({ kind: 'device', outputDeviceId: 'selected', effectiveOutputDeviceId: null, muted: false });
  await flush();
  expect(call.bridge.stop).toHaveBeenCalledTimes(1);
  expect(call.microphone.calls.enabled).toEqual([false]);
  expect(call.elements.size).toBe(0);
  expect(call.peer.meter).toBeNull();
  stopping.resolve();
  await flush();
  expect(call.microphone.calls.enabled).toEqual([false, true]);
  expect(call.elements.get('browser-mic')?.muted).toBe(false);
  expect(call.peer.meter).toBeTruthy();
  expect(call.logger.warn).toHaveBeenCalledWith('native receive fallback', { reason: 'unsupported_output' });
});

test('a helper fault is reported with its safe code, and later faults do not replace it', async () => {
  const call = await loadReceive();
  await call.activate();
  call.emit({ kind: 'fault', code: 'output-not-rendering' });
  await flush();
  call.receiver.setNativeVoiceCapability({ ...capability, stage: 'off' });
  expect(call.receiver.nativeVoiceTelemetryForReport()).toEqual({
    started: true,
    handedOff: true,
    fallback: 'helper_fault',
    code: 'output-not-rendering'
  });
});

test('fallback while deafened restores the browser microphone element and meter on undeafen', async () => {
  const call = await loadReceive();
  await call.activate();
  call.toggleOutputMute();
  call.emit({ kind: 'fault', code: 'device_lost' });
  await flush();
  expect(call.elements.size).toBe(0);
  expect(call.peer.meter).toBeNull();
  call.toggleOutputMute();
  expect(call.elements.get('browser-mic')?.muted).toBe(false);
  expect(call.peer.meter).toBeTruthy();
  expect(call.bridge.update.mock.lastCall?.[0].muted).toBe(true);
});

test('refused admission does not touch subscriptions or send credentials to the helper', async () => {
  const call = await loadReceive();
  call.admit.mockRejectedValue(call.refusal('refused', 'native_voice_off', 403));
  await call.start();
  expect(call.bridge.start).not.toHaveBeenCalled();
  expect(call.microphone.calls.subscribed).toEqual([true]);
  expect(call.logger.warn).toHaveBeenCalledWith('native receive fallback', {
    reason: 'admission_refused',
    code: 'native_voice_off'
  });
  await call.start();
  expect(call.admit).toHaveBeenCalledTimes(1);
});

test('explicit output selection maps the browser label to a WASAPI endpoint', async () => {
  const call = await loadReceive();
  const device = { kind: 'audiooutput', deviceId: 'browser-id', label: 'Headset (USB)' };
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { enumerateDevices: async () => [device] }
  });
  onTestFinished(() => {
    Reflect.deleteProperty(navigator, 'mediaDevices');
  });
  call.bridge.listOutputs.mockResolvedValue([{ id: 'wasapi-id', name: ' Headset (USB) ', isDefault: false }]);
  call.state.outputDeviceId = device.deviceId;
  await call.start();
  expect(call.bridge.start.mock.lastCall?.[0].outputDeviceId).toBe('wasapi-id');
});

test.each([2, 3])(
  'bridge 1.%i applies start gains, zero, resets to unity and per-person mute independently',
  async (minor) => {
    const call = await loadReceive(minor);
    call.settings.persistMasterVolume(200);
    call.settings.storeParticipantAudioPreference('peer:peer-remote', { volume: 1.5 });
    await call.activate();
    expect(call.bridge.start.mock.lastCall?.[0]).toMatchObject({ volumes: { 'mic-original': 1.5 }, masterVolume: 2 });

    call.settings.storeParticipantAudioPreference('peer:peer-remote', { volume: 0 });
    call.settings.persistMasterVolume(0);
    call.bus.syncAudioBusSettings();
    await flush();
    const callId = call.bridge.start.mock.lastCall?.[0].callId;
    expect(call.bridge.update.mock.lastCall?.[0]).toEqual({ callId, volumes: { 'mic-original': 0 }, masterVolume: 0 });

    call.settings.storeParticipantAudioPreference('peer:peer-remote', { muted: true });
    call.receiver.syncNativeVoiceReceive();
    await flush();
    expect(call.bridge.update.mock.lastCall?.[0]).toEqual({ callId, tracks: [], volumes: {} });

    call.settings.storeParticipantAudioPreference('peer:peer-remote', { muted: false, volume: 1 });
    call.settings.persistMasterVolume(100);
    call.bus.syncAudioBusSettings();
    await flush();
    expect(call.bridge.update.mock.lastCall?.[0]).toEqual({ callId, tracks: ['mic-original'], masterVolume: 1 });
    expect(call.receiver.isNativeVoiceReceiving()).toBe(true);
    expect(call.bridge.stop).not.toHaveBeenCalled();
  }
);

test.each([0, 1])('bridge 1.%i only receives legacy fields and falls back for changed gains', async (minor) => {
  const call = await loadReceive(minor);
  await call.activate();
  expect(call.bridge.start.mock.lastCall?.[0]).not.toHaveProperty('volumes');
  expect(call.bridge.start.mock.lastCall?.[0]).not.toHaveProperty('masterVolume');
  call.settings.persistMasterVolume(150);
  call.bus.syncAudioBusSettings();
  await flush();
  expect(call.receiver.nativeVoiceTelemetryForReport()).toEqual({
    started: true,
    handedOff: true,
    fallback: 'unsupported_volume'
  });
  expect(call.bridge.stop).toHaveBeenCalledOnce();
});

test('the 1.2 gain map respects its 128-SID limit without dropping any custom gains', async () => {
  const call = await loadReceive(2);
  call.settings.storeParticipantAudioPreference('peer:peer-remote', { volume: 1.5 });
  function addMic(index: number): void {
    const trackSid = `TR_test_${index}`;
    call.remote.trackPublications.set(trackSid, fakePublication('microphone', { trackSid }).publication);
  }
  for (let index = 1; index < 128; index += 1) addMic(index);
  await call.start();
  expect(Object.keys(call.bridge.start.mock.lastCall?.[0].volumes ?? {})).toHaveLength(128);

  addMic(128);
  call.receiver.syncNativeVoiceReceive();
  await flush();
  expect(call.bridge.update).not.toHaveBeenCalled();
  expect(call.bridge.stop).toHaveBeenCalledOnce();
  expect(call.receiver.nativeVoiceTelemetryForReport()?.fallback).toBe('track_volume_limit');
});

test('bridge 1.2 keeps a preferred endpoint through unplug, the default change and restoration', async () => {
  const call = await loadReceive(2);
  const device = { kind: 'audiooutput', deviceId: 'browser-id', label: 'Headset' };
  const endpoint = { id: 'wasapi-id', name: ' Headset ', isDefault: false };
  const enumerateDevices = vi.fn(async () => [device]);
  vi.stubGlobal('navigator', { mediaDevices: { enumerateDevices } });
  call.bridge.listOutputs.mockResolvedValue([endpoint]);
  call.state.outputDeviceId = device.deviceId;
  await call.activate();
  expect(call.bridge.start.mock.lastCall?.[0].outputDeviceId).toBe(endpoint.id);
  call.logger.info.mockClear();
  const deviceEvent = (effectiveOutputDeviceId: string, defaultOutputDeviceId: string, missing: boolean) =>
    call.emit({
      kind: 'device',
      outputDeviceId: endpoint.id,
      effectiveOutputDeviceId,
      defaultOutputDeviceId,
      muted: false,
      fallback: missing ? 'selected-output-unavailable' : null
    });

  enumerateDevices.mockResolvedValue([]);
  call.bridge.listOutputs.mockResolvedValue([]);
  call.receiver.syncNativeVoiceReceive({ devicesChanged: true });
  deviceEvent('default-1', 'default-1', true);
  deviceEvent('default-2', 'default-2', true);
  await flush();
  expect(call.logger.info).toHaveBeenCalledExactlyOnceWith('native receive using default output', {
    reason: 'selected-output-unavailable'
  });
  expect(call.bridge.update.mock.calls.every(([update]) => !Object.hasOwn(update, 'outputDeviceId'))).toBe(true);
  expect(call.receiver.isNativeVoiceReceiving()).toBe(true);

  enumerateDevices.mockResolvedValue([device]);
  call.bridge.listOutputs.mockResolvedValue([endpoint]);
  deviceEvent(endpoint.id, 'default-2', false);
  call.receiver.syncNativeVoiceReceive({ devicesChanged: true });
  await flush();
  expect(call.bridge.update.mock.calls.every(([update]) => !Object.hasOwn(update, 'outputDeviceId'))).toBe(true);
  expect(call.bridge.stop).not.toHaveBeenCalled();
  expect(call.microphone.calls.enabled).toEqual([false]);
  expect(call.receiver.nativeVoiceTelemetryForReport()).toEqual({ started: true, handedOff: true });
});

test('a saved output missing at start uses the default and maps the selected endpoint when it appears', async () => {
  const call = await loadReceive(2);
  const device = { kind: 'audiooutput', deviceId: 'browser-id', label: 'Headset' };
  const enumerateDevices = vi.fn(async (): Promise<(typeof device)[]> => []);
  vi.stubGlobal('navigator', { mediaDevices: { enumerateDevices } });
  call.state.outputDeviceId = device.deviceId;
  await call.activate();
  expect(call.bridge.start.mock.lastCall?.[0].outputDeviceId).toBeNull();

  enumerateDevices.mockResolvedValue([device]);
  call.bridge.listOutputs.mockResolvedValue([{ id: 'wasapi-id', name: device.label, isDefault: false }]);
  call.receiver.syncNativeVoiceReceive({ devicesChanged: true });
  await flush();
  expect(call.bridge.update.mock.lastCall?.[0].outputDeviceId).toBe('wasapi-id');
  expect(call.bridge.stop).not.toHaveBeenCalled();
});

test('turning native receive off returns to Chromium even with an eligible server snapshot', async () => {
  const call = await loadReceive(2);
  await call.activate();
  Object.defineProperty(call.ports.platform.desktop, 'nativeVoicePreference', { configurable: true, value: 'off' });
  onTestFinished(() => {
    Reflect.deleteProperty(call.ports.platform.desktop, 'nativeVoicePreference');
  });
  call.receiver.syncNativeVoiceReceive();
  await flush();
  expect(call.microphone.calls.enabled).toEqual([false, true]);
  expect(call.bridge.stop).toHaveBeenCalledOnce();
  expect(call.receiver.nativeVoiceTelemetryForReport()?.fallback).toBe('preference_disabled');
});

test.each(['on', 'default'] as const)('switching from off to %s waits for the next voice join', async (preference) => {
  const call = await loadReceive(2);
  const { writeDesktopNativeVoicePreference } = await import('@/platform/desktop-native-voice');
  const { getAppRealtime } = await import('@/api/realtime');
  const realtime = getAppRealtime();
  const send = vi.spyOn(realtime, 'send').mockImplementation(() => {});
  const restore = vi.spyOn(realtime, 'onRestore');
  const member = { roomId: ROOM_ID, peerId: call.state.peerId, sessionToken: SESSION_TOKEN };
  const join = () => call.ports.transport.realtime.join({ ...member, name: 'Local' });

  writeDesktopNativeVoicePreference('off');
  join();
  expect(send.mock.lastCall?.[1]).toMatchObject({ nativeVoicePreference: 'off' });
  await call.start();

  writeDesktopNativeVoicePreference(preference);
  call.receiver.syncNativeVoiceReceive();
  await flush();
  expect(call.admit).not.toHaveBeenCalled();
  expect(call.bridge.start).not.toHaveBeenCalled();
  expect(call.receiver.nativeVoiceTelemetryForReport()).toBeUndefined();

  defined(restore.mock.lastCall, 'realtime restore handler')[0](1);
  expect(send.mock.lastCall?.[1]).toMatchObject({ nativeVoicePreference: 'off' });
  await call.start();
  expect(call.admit).not.toHaveBeenCalled();

  call.ports.transport.realtime.leave(member);
  call.receiver.resetNativeVoiceReceive();
  join();
  expect(send.mock.lastCall?.[1]).toMatchObject({ nativeVoicePreference: preference });
  await call.activate();
  expect(call.admit).toHaveBeenCalledOnce();

  const stop = Promise.withResolvers<void>();
  call.bridge.stop.mockReturnValueOnce(stop.promise);
  writeDesktopNativeVoicePreference('off');
  call.receiver.syncNativeVoiceReceive();
  expect(call.bridge.stop).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(call.receiver.isNativeVoiceReceiving()).toBe(false);
  expect(call.microphone.calls.enabled).toEqual([false, true]);
  expect(call.receiver.nativeVoiceTelemetryForReport()?.fallback).toBe('preference_disabled');

  writeDesktopNativeVoicePreference(preference);
  defined(restore.mock.lastCall, 'realtime restore handler')[0](2);
  expect(send.mock.lastCall?.[1]).toMatchObject({ nativeVoicePreference: 'off' });
});

test('native polls measure coverage after handoff and resets, and preserve browser screen audio', async () => {
  const call = await loadReceive();
  const stats = await import('@voiceroom/call/engine/room/stats');
  const report = vi.spyOn(call.ports.transport.realtime, 'reportPoll').mockImplementation(() => {});
  stats.startPeerLatencyStats();
  onTestFinished(stats.stopPeerLatencyStats);
  await flush();
  expect(report.mock.lastCall?.[0].receiveEngine).toBe('browser');
  await call.activate();
  call.stats(48_000, { silentConcealedSamples: 0 });
  await vi.advanceTimersByTimeAsync(1_900);
  expect(report.mock.lastCall?.[0]).toMatchObject({ receiveEngine: 'native', heard: [] });
  expect(report.mock.lastCall?.[0].nativeHeard).toBeUndefined();
  call.stats(96_000, {
    jitterBufferDelaySeconds: 960,
    concealedSamples: 300,
    silentConcealedSamples: 100,
    concealmentEvents: 3
  });
  await vi.advanceTimersByTimeAsync(3000);
  expect(report.mock.lastCall?.[0]).toMatchObject({
    receiveEngine: 'native',
    nativeVoice: { started: true, handedOff: true },
    jitterBufferMs: 20,
    nativeHeard: { playedSamples: 48_000, concealedSamples: 200, gaps: 3 },
    heard: []
  });
  call.stats(0, { silentConcealedSamples: 0 });
  call.stats(144_000, {
    at: Date.now() + 1,
    jitterBufferDelaySeconds: 4_320,
    concealedSamples: 1_680,
    silentConcealedSamples: 240,
    concealmentEvents: 8
  });
  await vi.advanceTimersByTimeAsync(3000);
  expect(report.mock.lastCall?.[0]).toMatchObject({
    receiveEngine: 'native',
    jitterBufferMs: 30,
    nativeHeard: { playedSamples: 144_000, concealedSamples: 1_440, gaps: 8 }
  });
  call.stats(192_000, {
    jitterBufferDelaySeconds: 5_760,
    concealedSamples: 1_680,
    silentConcealedSamples: 240,
    concealmentEvents: 8
  });
  call.stats(96_000, { at: Date.now() - 3_000, concealedSamples: 300, silentConcealedSamples: 100 });
  await vi.advanceTimersByTimeAsync(3_000);
  expect(report.mock.lastCall?.[0]).toMatchObject({
    receiveEngine: 'native',
    nativeHeard: { playedSamples: 48_000, concealedSamples: 0, gaps: 0 }
  });
  call.stats(240_000, { jitterBufferDelaySeconds: 7_200, concealedSamples: 2_000, concealmentEvents: 9 });
  await vi.advanceTimersByTimeAsync(3_000);
  expect(report.mock.lastCall?.[0].receiveEngine).toBe('native');
  expect(report.mock.lastCall?.[0].nativeHeard).toBeUndefined();
  call.emit({ kind: 'fault', code: 'device_lost' });
  await vi.advanceTimersByTimeAsync(3000);
  expect(report.mock.lastCall?.[0]).toMatchObject({ receiveEngine: 'browser', jitterBufferMs: null });
  expect(report.mock.lastCall?.[0].nativeHeard).toBeUndefined();
  expect(call.screenAudio.calls.subscribed).toEqual([true]);
});

function reportOutput(
  call: Awaited<ReturnType<typeof loadReceive>>,
  effective: string | null,
  requested: string | null = null
) {
  call.emit({
    kind: 'device',
    outputDeviceId: requested,
    effectiveOutputDeviceId: effective,
    defaultOutputDeviceId: effective,
    fallback: requested && requested !== effective ? 'selected-output-unavailable' : null,
    muted: call.state.outputMuted
  });
}

test.each([null, 'headset'])(
  'missing native output restores Chromium despite incoming audio (%s)',
  async (requested) => {
    const call = await loadReceive(2);
    await call.activate();
    reportOutput(call, null, requested);
    await vi.advanceTimersByTimeAsync(900);
    call.stats(96_000);
    reportOutput(call, null, requested);
    expect(call.bridge.stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(call.microphone.calls.enabled).toEqual([false, true]);
    expect(call.logger.warn).toHaveBeenCalledWith('native receive fallback', {
      reason: 'unsupported_output',
      code: 'output-not-rendering'
    });
  }
);

test('native output restoration cancels the grace timer, including on an alternate endpoint', async () => {
  const call = await loadReceive(2);
  await call.activate();
  reportOutput(call, null, 'headset');
  await vi.advanceTimersByTimeAsync(900);
  reportOutput(call, 'speakers', 'headset');
  await vi.advanceTimersByTimeAsync(200);
  expect(call.bridge.stop).not.toHaveBeenCalled();
});

test('deafen pauses output-loss recovery until the listener resumes', async () => {
  const call = await loadReceive(2);
  await call.activate();
  reportOutput(call, null);
  call.toggleOutputMute();
  await vi.advanceTimersByTimeAsync(1100);
  expect(call.bridge.stop).not.toHaveBeenCalled();
  call.toggleOutputMute();
  await vi.advanceTimersByTimeAsync(1000);
  expect(call.bridge.stop).toHaveBeenCalledTimes(1);
});

test('probe keeps Chromium audible while the helper reports no route', async () => {
  const call = await loadReceive(2);
  await call.start();
  reportOutput(call, null);
  await call.probe();
  expect(call.bridge.update).not.toHaveBeenCalledWith(expect.objectContaining({ muted: false }));
  await vi.advanceTimersByTimeAsync(1000);
  expect(call.bridge.stop).toHaveBeenCalledTimes(1);
  expect(call.microphone.calls.enabled).toEqual([]);
});

test('reason-aware shells receive the bounded fallback reason on stop', async () => {
  const call = await loadReceive(2);
  const stopWithReason = vi.fn(async () => {});
  Object.assign(call.bridge, { stopWithReason });
  await call.activate();
  reportOutput(call, null);
  await vi.advanceTimersByTimeAsync(1000);
  expect(stopWithReason).toHaveBeenCalledExactlyOnceWith({
    callId: call.bridge.start.mock.lastCall?.[0].callId,
    reason: 'unsupported_output'
  });
  expect(call.bridge.stop).not.toHaveBeenCalled();
});

test.each([true, false])('restored output requires fresh confirmation (new media progress %s)', async (progress) => {
  const call = await loadReceive(2);
  await call.start();
  await call.probe();
  await vi.advanceTimersByTimeAsync(900);
  call.stats(48_000);
  reportOutput(call, null);
  const audio = defined(call.elements.get('browser-mic'), 'browser audio');
  expect(audio.muted).toBe(false);
  await vi.advanceTimersByTimeAsync(200);
  call.stats(96_000);
  expect(call.receiver.isNativeVoiceReceiving()).toBe(false);
  reportOutput(call, 'restored');
  expect(call.receiver.isNativeVoiceReceiving()).toBe(false);
  expect(audio.muted).toBe(true);
  await vi.advanceTimersByTimeAsync(1000);
  call.stats(144_000); // First report may include synthetic samples generated during route loss.
  await vi.advanceTimersByTimeAsync(1000);
  if (progress) call.stats(192_000);
  expect(call.receiver.isNativeVoiceReceiving()).toBe(false);
  await vi.advanceTimersByTimeAsync(100);
  expect(call.receiver.isNativeVoiceReceiving()).toBe(progress);
  expect(call.bridge.stop).toHaveBeenCalledTimes(progress ? 0 : 1);
  if (!progress) expect(audio.muted).toBe(false);
});

test('a slow start is judged by its own bound while Chromium stays audible', async () => {
  const call = await loadReceive();
  const starting = Promise.withResolvers<{ ok: true }>();
  call.bridge.start.mockReturnValueOnce(starting.promise);
  const audio = defined(call.elements.get('browser-mic'), 'browser microphone element');
  await call.start();
  // Longer than the playout window and the shell's own join deadline.
  await vi.advanceTimersByTimeAsync(15_000);
  expect(call.bridge.stop).not.toHaveBeenCalled();
  expect(audio.muted).toBe(false);
  expect(call.microphone.calls.enabled).toEqual([]);
  starting.resolve({ ok: true });
  await flush();
  await call.probe();
  await call.confirm();
  expect(call.receiver.isNativeVoiceReceiving()).toBe(true);
});

test('a hung start still falls back, and the playout window opens only after its acknowledgement', async () => {
  const call = await loadReceive();
  call.bridge.start.mockReturnValueOnce(new Promise(() => {}));
  const audio = defined(call.elements.get('browser-mic'), 'browser microphone element');
  await call.start();
  await vi.advanceTimersByTimeAsync(16_999);
  expect(call.bridge.stop).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(call.receiver.nativeVoiceTelemetryForReport()).toEqual({ fallback: 'start_failed' });
  expect(audio.muted).toBe(false);
  expect(call.bridge.stop).toHaveBeenCalledTimes(1);
});

test('an acknowledged start without playout still stalls in one window', async () => {
  const call = await loadReceive();
  await call.start();
  await vi.advanceTimersByTimeAsync(4_001);
  expect(call.receiver.nativeVoiceTelemetryForReport()?.fallback).toBe('stats_stalled');
});

test('a reconnect uses its own deadline and playout gets a fresh window after it', async () => {
  const call = await loadReceive();
  await call.activate();
  await vi.advanceTimersByTimeAsync(3_000);
  call.emit({ kind: 'transport', state: 'reconnecting' });
  // Samples that keep arriving without media, or draining the buffer, must not arm the playout window.
  for (let second = 0; second < 7; second++) {
    await vi.advanceTimersByTimeAsync(1_000);
    call.stats(48_000 + Math.min(second, 1));
  }
  expect(call.bridge.stop).not.toHaveBeenCalled();
  call.emit({ kind: 'transport', state: 'connected' });
  await vi.advanceTimersByTimeAsync(3_500);
  expect(call.bridge.stop).not.toHaveBeenCalled();
  call.stats(96_000);
  await vi.advanceTimersByTimeAsync(3_999);
  expect(call.bridge.stop).not.toHaveBeenCalled();
  // Media came back, so a later reconnect has its whole deadline again.
  call.emit({ kind: 'transport', state: 'reconnecting' });
  await vi.advanceTimersByTimeAsync(7_999);
  expect(call.bridge.stop).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(call.receiver.nativeVoiceTelemetryForReport()?.fallback).toBe('transport_disconnected');
  expect(call.microphone.calls.subscribed).toEqual([true]);
  expect(call.microphone.calls.enabled).toEqual([false, true]);
});

test('a flapping transport without media cannot extend the reconnect deadline', async () => {
  const call = await loadReceive();
  await call.activate();
  for (let flap = 0; flap < 3; flap++) {
    call.emit({ kind: 'transport', state: 'reconnecting' });
    await vi.advanceTimersByTimeAsync(1_500);
    call.emit({ kind: 'transport', state: 'connected' });
    await vi.advanceTimersByTimeAsync(1_500);
  }
  expect(call.receiver.isNativeVoiceReceiving()).toBe(true);
  call.emit({ kind: 'transport', state: 'reconnecting' });
  await flush();
  expect(call.receiver.nativeVoiceTelemetryForReport()?.fallback).toBe('transport_disconnected');
  expect(call.microphone.calls.enabled).toEqual([false, true]);
});

test('a disconnect during a reconnect shortens the wait and is not restarted by a repeat', async () => {
  const call = await loadReceive();
  await call.activate();
  call.emit({ kind: 'transport', state: 'reconnecting' });
  await vi.advanceTimersByTimeAsync(1_000);
  call.emit({ kind: 'transport', state: 'disconnected' });
  await vi.advanceTimersByTimeAsync(2_000);
  call.emit({ kind: 'transport', state: 'disconnected' });
  await vi.advanceTimersByTimeAsync(1_001);
  expect(call.receiver.nativeVoiceTelemetryForReport()?.fallback).toBe('transport_disconnected');
});

test.each([
  ['join-timeout', 'fault'],
  ['join-failed', 'refusal'],
  ['device-unavailable', 'refusal']
] as const)('a start that failed with %s (%s) is readmitted only if the network caused it', async (code, shape) => {
  const call = await loadReceive();
  if (shape === 'refusal') call.bridge.start.mockResolvedValueOnce({ ok: false, code });
  else call.bridge.start.mockReturnValueOnce(new Promise(() => {}));
  await call.start();
  if (shape === 'fault') call.emit({ kind: 'fault', code });
  await flush();
  const first = call.receiver.nativeVoiceTelemetryForReport();
  expect(first?.fallback).toBe(shape === 'fault' ? 'helper_fault' : 'start_refused');
  vi.spyOn(call.ports.transport.realtime, 'isConnected').mockReturnValue(true);
  call.state.voiceConnection = 'connected';
  call.receiver.resumeNativeVoiceAfterReconnect();
  await flush();
  expect(call.admit).toHaveBeenCalledTimes(code === 'device-unavailable' ? 1 : 2);
  expect(call.receiver.nativeVoiceTelemetryForReport()?.fallback).toBe(first?.fallback);
});

/** Plays natively inside a healthy room recovery, then lets the media stop without a word. */
async function stallNatively() {
  const call = await loadReceive(2);
  const room = await recoverRoom(call);
  await call.activate();
  const stall = () => vi.advanceTimersByTimeAsync(4_001);
  const readmitted = async (expected: boolean) => {
    await flush();
    expect(call.admit).toHaveBeenCalledTimes(expected ? 2 : 1);
    expect(call.receiver.nativeVoiceTelemetryForReport()?.fallback).toBe('stats_stalled');
  };
  const liveKitOutage = () => {
    room.recovery.notifyLiveKitReconnecting();
    room.recovery.notifyLiveKitReconciled();
  };
  const appOutage = (epoch: number) => {
    room.connected.mockReturnValue(false);
    room.recovery.notifyRoomAppConnection(false, epoch);
    return () => {
      room.connected.mockReturnValue(true);
      room.recovery.notifyRoomAppConnection(true, epoch + 1);
      room.snapshot(epoch + 1);
    };
  };
  return { ...call, ...room, stall, readmitted, liveKitOutage, appOutage };
}

test('a stall followed by a LiveKit outage is readmitted once the room recovers', async () => {
  const call = await stallNatively();
  await call.stall();
  await vi.advanceTimersByTimeAsync(15_000);
  call.liveKitOutage();
  await call.readmitted(true);
});

test('a stall followed by a late app socket loss is readmitted after that recovery', async () => {
  const call = await stallNatively();
  await call.stall();
  await vi.advanceTimersByTimeAsync(55_000);
  const restore = call.appOutage(1);
  await vi.advanceTimersByTimeAsync(20_000);
  await call.readmitted(false);
  restore();
  await call.readmitted(true);
});

test('a stall inside an outage already under way is readmitted', async () => {
  const call = await stallNatively();
  const restore = call.appOutage(1);
  await call.stall();
  restore();
  await call.readmitted(true);
});

test('a stall with no outage near it stays on Chromium', async () => {
  const call = await stallNatively();
  await call.stall();
  // Every accepted snapshot of a healthy room reports a recovery.
  call.snapshot(1);
  await call.readmitted(false);
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  call.liveKitOutage();
  await call.readmitted(false);
  const restore = call.appOutage(1);
  restore();
  await call.readmitted(false);
});

test('an outage long before the stall does not excuse it', async () => {
  const call = await stallNatively();
  call.liveKitOutage();
  // Audio carried on for a while after that reconnect.
  for (let second = 1; second <= 20; second++) {
    await vi.advanceTimersByTimeAsync(1_000);
    call.stats(48_000 + second * 48_000);
  }
  await call.stall();
  call.snapshot(1);
  await call.readmitted(false);
});

test('a recovery that arrives too long after the stall does not readmit', async () => {
  const call = await stallNatively();
  await call.stall();
  const restore = call.appOutage(1);
  await vi.advanceTimersByTimeAsync(120_001);
  restore();
  await call.readmitted(false);
});

test('a helper fault is not readmitted by an outage', async () => {
  const call = await loadReceive(2);
  const room = await recoverRoom(call);
  await call.activate();
  call.emit({ kind: 'fault', code: 'output-not-rendering' });
  await flush();
  room.recovery.notifyLiveKitReconnecting();
  room.recovery.notifyLiveKitReconciled();
  await flush();
  expect(call.admit).toHaveBeenCalledTimes(1);
});
