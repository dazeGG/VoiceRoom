import { createPinia, setActivePinia } from 'pinia';
import { reactive } from 'vue';
import { expect, test, vi, onTestFinished } from 'vitest';
import type { CallE2eeState } from '../../src/engine/core/types';
import type { NativeVoiceBridge, NativeVoiceEvent } from '../../src/engine/desktop-capabilities';
import type { PrivateBridge, PrivateCallApi, PrivateCommands, PrivateSeat } from '../../src/engine/native-private-api';
import { installWebCallPortsForTest } from '../../../../apps/web/test/helpers/call-ports';
import { parseIntent } from '../../src/engine/media/private-media-profiles';

const local = 'c-' + '1'.repeat(32);
const peer = 'c-' + '2'.repeat(32);
const generation = '3'.repeat(32);
const callId = 'cafe0000-0000-4000-8000-000000000001';
const grant = {
  ok: true as const,
  callId,
  roomId: 'private-room',
  room: 'private-room',
  identity: local,
  peer,
  generation,
  url: 'wss://private.invalid',
  token: 'scoped',
  ttlSeconds: 60
};
const fresh = { roomId: grant.roomId, peerId: 'c-' + '4'.repeat(32), seatToken: crypto.randomUUID() };
const confirmed = { phase: 'secured', code: ['🐶', '🐱', '🐭', '🐰'], failure: null } satisfies CallE2eeState;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<T>((y, n) => {
    resolve = y;
    reject = n;
  });
  return { promise, resolve, reject };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

async function connectMixed(f: Fixture, cue: (payload: unknown) => unknown = () => ({ handled: true })) {
  f.ports.storage.write('voice-room:notification-volume', '100');
  f.bridge.getCapability.mockResolvedValue({ ...f.capable, privateMediaVersion: 2 });
  const qualification = deferred<{ ok: true; sources: [] }>();
  const call = f.call.getMockImplementation();
  if (!call) throw Error('Missing private command fixture');
  f.call.mockImplementation(async (command, payload) => {
    if (command === 'private-media-open') return qualification.promise;
    if (command === 'private-media-cue') return cue(payload);
    return call(command, payload);
  });
  f.state.microphoneMode = 'open';
  expect(await f.connect()).toBe(true);
  f.status(confirmed);
  await vi.waitFor(() => expect(f.call).toHaveBeenCalledWith('private-media-open', { sources: [] }));
  expect(f.call).not.toHaveBeenCalledWith('owner-mic', expect.objectContaining({ enabled: true }));
  qualification.resolve({ ok: true, sources: [] });
  await vi.waitFor(() => expect(f.call).toHaveBeenCalledWith('owner-mic', expect.objectContaining({ enabled: true })));
}

test('private mixed cues use the packaged route and the mic waits for that route', async () => {
  const f = await fixture();
  await connectMixed(f);
  const direct = vi.fn();
  expect(f.controller.playNativePrivateCue('peer-join', 1, direct)).toBe(true);
  await vi.waitFor(() =>
    expect(f.call).toHaveBeenCalledWith('private-media-cue', { cue: 'peer-join', volume: 1, set: 'standard' })
  );
  expect(direct).not.toHaveBeenCalled();
});

test('the private cue carries the current cue set', async () => {
  const f = await fixture();
  await connectMixed(f);
  (await import('../../src/engine/media/cue-files')).setCueSet('newyear');
  expect(f.controller.playNativePrivateCue('mic-mute', 0.5, vi.fn())).toBe(true);
  await vi.waitFor(() =>
    expect(f.call).toHaveBeenCalledWith('private-media-cue', { cue: 'mic-mute', volume: 0.5, set: 'newyear' })
  );
});

test('a desktop that rejects the cue set still gets the plain cue and stays on the private route', async () => {
  const f = await fixture();
  await connectMixed(f, (payload) => {
    if (payload && typeof payload === 'object' && 'set' in payload) throw Error('bad-payload');
    return { handled: true };
  });
  const direct = vi.fn();
  expect(f.controller.playNativePrivateCue('peer-join', 1, direct)).toBe(true);
  await vi.waitFor(() => expect(f.call).toHaveBeenCalledWith('private-media-cue', { cue: 'peer-join', volume: 1 }));
  expect(f.controller.playNativePrivateCue('peer-leave', 1, direct)).toBe(true);
  await vi.waitFor(() => expect(f.call).toHaveBeenCalledWith('private-media-cue', { cue: 'peer-leave', volume: 1 }));
  expect(f.call).not.toHaveBeenCalledWith(
    'private-media-cue',
    expect.objectContaining({ cue: 'peer-leave', set: 'standard' })
  );
  expect(direct).not.toHaveBeenCalled();
});

async function fixture() {
  vi.resetModules();
  setActivePinia(createPinia());
  await installWebCallPortsForTest();
  const ports = (await import('../../src/engine/ports')).getCallPorts();
  const { state } = await import('../../src/engine/core/room-runtime.store');
  const controller = await import('../../src/engine/services/native-private-call');
  onTestFinished(() => controller.resetNativePrivateCall());
  vi.spyOn(ports.identity, 'current').mockReturnValue({ kind: 'account', profile: null });
  ports.storage.write('voice-room:notification-volume', '0');
  Object.assign(state, {
    callId,
    roomId: grant.roomId,
    peerId: local,
    sessionToken: crypto.randomUUID(),
    serverPeerSyncReady: true,
    serverPeerIds: reactive(new Set([peer])),
    noiseMode: 'browser',
    microphoneMode: 'push-to-talk',
    microphoneVolume: 100,
    microphoneDeviceId: '',
    cameraDeviceId: '',
    outputDeviceId: '',
    outputMuted: false,
    muted: false,
    pushToTalkActive: false
  });
  const api = {
    bootstrap: vi.fn<PrivateCallApi['bootstrap']>().mockResolvedValue(grant),
    activate: vi.fn<PrivateCallApi['activate']>().mockResolvedValue({ ok: true }),
    browser: vi.fn<PrivateCallApi['browser']>().mockResolvedValue(fresh)
  };
  let listener: ((e: NativeVoiceEvent) => void) | undefined;
  const call = vi.fn(async (command: string, payload: unknown): Promise<unknown> => {
    switch (command) {
      case 'owner-arm':
        return { armed: true };
      case 'owner-mic':
        return payload;
      case 'owner-processing':
        return { applied: true };
      case 'private-status':
        return { phase: 'agreeing', code: null, failure: null };
      case 'private-media-stop':
        return { ok: true };
      case 'private-media-output':
        return { ok: true };
      case 'private-media-open': {
        const intent = parseIntent(payload);
        if (!intent) throw Error('Invalid private media intent');
        return { ok: true, ...intent, sources: intent.sources.filter((source) => source !== 'screen_share_audio') };
      }
      default:
        throw Error('Unexpected private command');
    }
  });
  const capable = {
    available: true,
    protocol: { major: 1, minor: 3 },
    privateVersion: 1,
    ownerAudio: { profile: 'webrtc-apm', maxGain: 2, noiseModes: ['off', 'browser'] }
  } as const;
  function privateCommand<K extends keyof PrivateCommands>(input: {
    callId: string;
    generation: string;
    command: K;
    payload: PrivateCommands[K][0];
  }): Promise<PrivateCommands[K][1]>;
  function privateCommand({ command, payload }: Parameters<PrivateBridge['privateCommand']>[0]): Promise<unknown> {
    return call(command, payload);
  }
  const bridge = {
    privateCommand,
    startPrivate: vi.fn<PrivateBridge['startPrivate']>().mockResolvedValue({ ok: true }),
    getCapability: vi.fn<NativeVoiceBridge['getCapability']>().mockResolvedValue(capable),
    awaitCaptureCutoff: vi.fn(async () => true),
    stop: vi.fn(async () => {}),
    update: vi.fn(async () => ({ ok: true as const })),
    start: vi.fn(),
    listOutputs: async () => [],
    onEvent(fn: (e: NativeVoiceEvent) => void) {
      listener = fn;
      return () => {
        listener = undefined;
      };
    }
  };
  ports.transport.privateCall = api;
  ports.platform.desktop = { nativeVoice: bridge, nativeVoicePreference: 'on' };
  const browser = vi.fn<(seat?: PrivateSeat) => Promise<boolean>>().mockResolvedValue(true);
  const failure = vi.fn();
  async function connect() {
    const candidate = await controller.probeNativePrivateCall();
    if (!candidate) throw Error('Expected qualified helper');
    return controller.connectNativePrivateCall(candidate, browser, failure);
  }
  function status(s: CallE2eeState) {
    listener?.({ kind: 'private-status', callId: generation, ...s });
  }
  return { api, bridge, ports, state, controller, browser, failure, connect, call, status, capable };
}

test('only the profile-capable shell receives bounded preset intents and actual screen sources', async () => {
  const f = await fixture();
  f.bridge.getCapability.mockResolvedValueOnce({ ...f.capable, privateMediaVersion: 1 });
  expect((await f.controller.probeNativePrivateCall())?.mixed).toBeUndefined();
  f.bridge.getCapability.mockResolvedValue({ ...f.capable, privateMediaVersion: 2 });
  expect(await f.connect()).toBe(true);
  f.status(confirmed);
  await vi.waitFor(() => expect(f.call).toHaveBeenCalledWith('private-media-open', { sources: [] }));
  expect(await f.controller.togglePrivateMedia('screen_share', 'source-5')).toBe(true);
  expect(f.call).toHaveBeenCalledWith('private-media-open', {
    sources: ['screen_share', 'screen_share_audio'],
    screenProfileId: 'source-5'
  });
  expect(f.controller.privateMediaSources.value).toEqual(['screen_share']);
  f.state.joined = true;
  const presence = vi.spyOn(f.ports.transport.realtime, 'updatePeer').mockImplementation(() => {});
  await (await import('../../src/engine/room/presence')).postState();
  expect(presence.mock.lastCall?.[0].patch).toMatchObject({
    screen: true,
    screenAudio: false,
    screenProfileId: 'source-5'
  });
  const operations = f.call.mock.calls.length;
  expect(await f.controller.togglePrivateMedia('screen_share', 'high-60')).toBe(false);
  expect(f.call).toHaveBeenCalledTimes(operations);
  expect(f.controller.privateMediaSources.value).toEqual(['screen_share']);
});

test('normal camera selection waits for private cutoff and the fresh browser seat before capture', async () => {
  const f = await fixture();
  f.bridge.getCapability.mockResolvedValue({ ...f.capable, privateMediaVersion: 2 });
  expect(await f.connect()).toBe(true);
  f.status(confirmed);
  await vi.waitFor(() => expect(f.call).toHaveBeenCalledWith('private-media-open', { sources: [] }));
  expect(await f.controller.togglePrivateMedia('camera')).toBe(true);
  const { createParticipant } = await import('../../src/engine/room/participants');
  f.state.self = createParticipant({ id: local, isLocal: true, name: 'Local' });
  f.state.joined = true;
  f.ports.mediaPolicy = { camera: true };
  const { switchCamera } = await import('../../src/engine/services/camera-service');
  const stop = deferred<void>();
  const connected = deferred<boolean>();
  f.bridge.stop.mockReturnValueOnce(stop.promise);
  f.browser.mockReturnValueOnce(connected.promise);
  const getUserMedia = vi.fn<MediaDevices['getUserMedia']>(async () => {
    throw Error('Test capture stops before hardware');
  });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const change = switchCamera('selected-camera');
  expect(f.bridge.stop).toHaveBeenCalledWith({ callId: generation });
  expect(f.browser).not.toHaveBeenCalled();
  expect(getUserMedia).not.toHaveBeenCalled();
  stop.resolve();
  await vi.waitFor(() => expect(f.browser).toHaveBeenCalledWith(fresh));
  expect(getUserMedia).not.toHaveBeenCalled();
  connected.resolve(true);
  await change;
  expect(getUserMedia).toHaveBeenCalledOnce();
  expect(getUserMedia.mock.lastCall?.[0]).toMatchObject({
    audio: false,
    video: { deviceId: { exact: 'selected-camera' } }
  });
});

test.each(['camera', 'screen_share'] as const)(
  'an off click never opens browser %s capture after private retirement fails and falls back',
  async (source) => {
    const f = await fixture();
    f.bridge.getCapability.mockResolvedValue({ ...f.capable, privateMediaVersion: 2 });
    expect(await f.connect()).toBe(true);
    f.status(confirmed);
    await vi.waitFor(() => expect(f.call).toHaveBeenCalledWith('private-media-open', { sources: [] }));
    expect(await f.controller.togglePrivateMedia(source, source === 'screen_share' ? 'balanced-30' : undefined)).toBe(
      true
    );
    f.state.joined = true;
    f.ports.mediaPolicy = { camera: true };
    const getUserMedia = vi.fn();
    const getDisplayMedia = vi.fn();
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia, getDisplayMedia } });
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    f.call.mockRejectedValueOnce(Error('Private retirement timed out'));
    if (source === 'camera') await (await import('../../src/engine/services/camera-service')).toggleCamera();
    else await (await import('../../src/engine/services/screen-share-service')).handleScreenButtonClick();
    expect(f.browser).toHaveBeenCalledWith(fresh);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(getDisplayMedia).not.toHaveBeenCalled();
  }
);

test.each(['camera', 'screen_share'] as const)(
  'cancelling private %s capture does not open a second permission prompt in the browser',
  async (source) => {
    const f = await fixture();
    f.bridge.getCapability.mockResolvedValue({ ...f.capable, privateMediaVersion: 2 });
    expect(await f.connect()).toBe(true);
    f.status(confirmed);
    await vi.waitFor(() => expect(f.call).toHaveBeenCalledWith('private-media-open', { sources: [] }));
    f.state.joined = true;
    f.ports.mediaPolicy = { camera: true };
    const getUserMedia = vi.fn();
    const getDisplayMedia = vi.fn();
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia, getDisplayMedia } });
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const original = f.call.getMockImplementation();
    f.call.mockImplementation(async (command, payload) => {
      const intent = command === 'private-media-open' ? parseIntent(payload) : undefined;
      if (intent?.sources.length) return { ok: false, code: 'cancelled' };
      return original?.(command, payload);
    });
    if (source === 'camera') await (await import('../../src/engine/services/camera-service')).toggleCamera();
    else await (await import('../../src/engine/services/screen-share-service')).handleScreenButtonClick();
    expect(f.controller.privateMediaSources.value).toEqual([]);
    expect(f.browser).not.toHaveBeenCalled();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(getDisplayMedia).not.toHaveBeenCalled();
  }
);

test('private capture requires a qualified APM, exact gain and supported noise mode', async () => {
  const f = await fixture();
  f.bridge.getCapability.mockResolvedValueOnce({
    available: true,
    protocol: { major: 1, minor: 3 },
    privateVersion: 1
  });
  expect(await f.controller.probeNativePrivateCall()).toBeUndefined();
  f.state.microphoneVolume = 201;
  expect(await f.controller.probeNativePrivateCall()).toBeUndefined();
  f.state.microphoneVolume = 200;
  f.state.noiseMode = 'rnnoise';
  expect(await f.controller.probeNativePrivateCall()).toBeUndefined();
  f.state.noiseMode = 'off';
  expect(await f.controller.probeNativePrivateCall()).toBeDefined();
  expect(f.api.bootstrap).not.toHaveBeenCalled();
});

test('a private profile refusal before bootstrap uses ordinary encrypted admission', async () => {
  const f = await fixture();
  const candidate = await f.controller.probeNativePrivateCall();
  if (!candidate) throw Error('Expected qualified helper');
  f.state.noiseMode = 'rnnoise';
  expect(await f.controller.connectNativePrivateCall(candidate, f.browser, f.failure)).toBe(true);
  expect(f.api.bootstrap).not.toHaveBeenCalled();
  expect(f.api.browser).not.toHaveBeenCalled();
  expect(f.browser).toHaveBeenCalledWith(undefined);
  expect(f.failure).not.toHaveBeenCalled();
});

test('private handoff cuts off the helper before waiting for realtime recovery', async () => {
  const f = await fixture();
  const candidate = await f.controller.probeNativePrivateCall();
  if (!candidate) throw Error('Expected qualified helper');
  const ready = deferred<void>();
  const connected = await f.controller.connectNativePrivateCall(candidate, f.browser, f.failure, async (action) => {
    await ready.promise;
    return action();
  });
  expect(connected).toBe(true);
  const handoff = f.controller.requirePrivateBrowserMedia();
  expect(f.bridge.stop).toHaveBeenCalledWith({ callId: generation });
  await Promise.resolve();
  expect(f.api.browser).not.toHaveBeenCalled();
  ready.resolve();
  expect(await handoff).toBe(true);
  expect(f.api.browser).toHaveBeenCalledOnce();
  expect(f.browser).toHaveBeenCalledWith(fresh);
  expect(f.failure).not.toHaveBeenCalled();
});

test.each([403, 404, 409, 503])('ambiguous grants never fall back to the original seat (%i)', async (status) => {
  const f = await fixture();
  const definitive = status === 403;
  f.api.bootstrap.mockRejectedValue(Error('refused'));
  vi.spyOn(f.ports.transport, 'failure').mockReturnValue({
    status,
    code: definitive ? 'native_voice_ineligible' : 'livekit_gate_unavailable',
    message: ''
  });
  expect(await f.connect()).toBe(definitive);
  expect(f.api.bootstrap).toHaveBeenCalledTimes(definitive ? 1 : 2);
  if (!definitive) expect(f.api.bootstrap.mock.calls[0]).toEqual(f.api.bootstrap.mock.calls[1]);
  expect(f.browser).toHaveBeenCalledTimes(definitive ? 1 : 0);
  expect(f.failure).toHaveBeenCalledTimes(definitive ? 0 : 1);
  expect(f.bridge.startPrivate).not.toHaveBeenCalled();
});
test('a remote outside the active roster cannot start native even with a grant', async () => {
  const f = await fixture();
  f.state.serverPeerIds = reactive(new Set(['c-' + 'e'.repeat(32)]));
  expect(await f.connect()).toBe(true);
  expect(f.bridge.startPrivate).not.toHaveBeenCalled();
  expect(f.api.activate).not.toHaveBeenCalled();
  expect(f.browser).toHaveBeenCalledWith(fresh);
});
test('PTT released during an unacknowledged enable requires physical cutoff and a fresh browser seat', async () => {
  const f = await fixture();
  expect(await f.connect()).toBe(true);
  expect(f.api.activate).not.toHaveBeenCalled();
  const activation = deferred<{ ok: true }>();
  f.api.activate.mockReturnValueOnce(activation.promise);
  f.status(confirmed);
  expect(f.call).not.toHaveBeenCalledWith('owner-arm', {});
  activation.resolve({ ok: true });
  await vi.waitFor(() => expect(f.call).toHaveBeenCalledWith('owner-mic', { enabled: false, inputDevice: null }));
  const enabling = deferred<{ enabled: boolean }>(),
    cutoff = deferred<void>(),
    reconnect = deferred<boolean>();
  f.call.mockReturnValueOnce(enabling.promise);
  f.bridge.stop.mockReturnValueOnce(cutoff.promise);
  f.browser.mockReturnValueOnce(reconnect.promise);
  f.state.pushToTalkActive = true;
  expect(f.call).toHaveBeenCalledWith('owner-mic', { enabled: true, inputDevice: null });
  f.state.pushToTalkActive = false;
  expect(f.bridge.stop).toHaveBeenCalledWith({ callId: generation });
  expect(f.state.muted).toBe(true);
  expect(f.state.callE2ee?.code).toBeNull();
  expect(f.api.browser).not.toHaveBeenCalled();
  enabling.resolve({ enabled: true });
  cutoff.resolve();
  await vi.waitFor(() => expect(f.browser).toHaveBeenCalledWith(fresh));
  expect(f.controller.hasNativePrivateCall()).toBe(false);
  reconnect.resolve(false);
  await vi.waitFor(() => expect(f.failure).toHaveBeenCalledOnce());
});
test('private capture does not reissue an expired global press and accepts the next press', async () => {
  const f = await fixture();
  expect(await f.connect()).toBe(true);
  f.status(confirmed);
  await vi.waitFor(() => expect(f.call).toHaveBeenCalledWith('owner-mic', { enabled: false, inputDevice: null }));
  f.call.mockClear();
  f.call.mockResolvedValueOnce({ enabled: false, pttReleased: true });
  f.state.pushToTalkPressId = 21;
  f.state.pushToTalkActive = true;
  await vi.waitFor(() =>
    expect(f.call).toHaveBeenCalledWith('owner-mic', {
      enabled: true,
      inputDevice: null,
      pressId: 21
    })
  );
  expect(f.call).toHaveBeenCalledOnce();
  expect(f.bridge.stop).not.toHaveBeenCalled();

  f.state.pushToTalkPressId = 22;
  await vi.waitFor(() =>
    expect(f.call).toHaveBeenCalledWith('owner-mic', {
      enabled: true,
      inputDevice: null,
      pressId: 22
    })
  );
  expect(f.call).toHaveBeenCalledTimes(2);
});
test('unconfirmed process stop cannot open the next seat or browser input', async () => {
  const f = await fixture();
  expect(await f.connect()).toBe(true);
  f.bridge.stop.mockRejectedValueOnce(Error('still-running'));
  expect(await f.controller.requirePrivateBrowserMedia()).toBe(false);
  expect(f.api.browser).not.toHaveBeenCalled();
  expect(f.browser).not.toHaveBeenCalled();
  expect(f.failure).toHaveBeenCalledOnce();
});
test('a late fresh-seat browser refusal after leave cannot fail a new call', async () => {
  const f = await fixture();
  expect(await f.connect()).toBe(true);
  const reconnect = deferred<boolean>();
  f.browser.mockReturnValueOnce(reconnect.promise);
  const switching = f.controller.requirePrivateBrowserMedia();
  await vi.waitFor(() => expect(f.browser).toHaveBeenCalledOnce());
  f.controller.resetNativePrivateCall();
  reconnect.reject(Error('old-connect'));
  expect(await switching).toBe(false);
  expect(f.failure).not.toHaveBeenCalled();
});
test('a late key receipt or roster loss cannot authorize a different private participant', async () => {
  const f = await fixture();
  expect(await f.connect()).toBe(true);
  const activating = deferred<{ ok: true }>();
  f.api.activate.mockReturnValueOnce(activating.promise);
  f.status(confirmed);
  expect(f.api.activate).toHaveBeenCalledOnce();
  f.state.serverPeerIds.delete(peer);
  activating.resolve({ ok: true });
  await vi.waitFor(() => expect(f.browser).toHaveBeenCalledWith(fresh));
  expect(f.bridge.stop).toHaveBeenCalledWith({ callId: generation });
  expect(f.call).not.toHaveBeenCalledWith('owner-arm', {});
  expect(f.state.callE2ee?.code).toBeNull();
});
test('replacing the active local seat retires its capture without acting on the replacement', async () => {
  const f = await fixture();
  expect(await f.connect()).toBe(true);
  f.state.peerId = fresh.peerId;
  expect(f.controller.hasNativePrivateCall()).toBe(false);
  expect(f.bridge.stop).toHaveBeenCalledWith({ callId: generation });
  expect(f.api.browser).not.toHaveBeenCalled();
  expect(f.failure).not.toHaveBeenCalled();
});
test('a processing refusal hard-mutes the browser handoff', async () => {
  const f = await fixture();
  expect(await f.connect()).toBe(true);
  f.status(confirmed);
  await vi.waitFor(() => expect(f.call).toHaveBeenCalledWith('owner-mic', { enabled: false, inputDevice: null }));
  f.call.mockRejectedValueOnce(Error('processing-failed'));
  f.state.microphoneVolume = 125;
  await vi.waitFor(() => expect(f.browser).toHaveBeenCalledWith(fresh));
  expect(f.state.muted).toBe(true);
  expect(f.bridge.stop).toHaveBeenCalledOnce();
});
test.each([true, false])(
  'outbound dialing waits for both canonical seats and honors leave (answered=%s)',
  async (answered) => {
    const f = await fixture();
    f.state.serverPeerIds.clear();
    const connecting = f.connect();
    await vi.waitFor(() => expect(f.controller.hasNativePrivateCall()).toBe(true));
    expect(f.api.bootstrap).not.toHaveBeenCalled();
    expect(f.browser).not.toHaveBeenCalled();
    if (answered) f.state.serverPeerIds.add(peer);
    else f.controller.resetNativePrivateCall();
    expect(await connecting).toBe(answered);
    expect(f.api.bootstrap).toHaveBeenCalledTimes(answered ? 1 : 0);
    expect(f.bridge.startPrivate).toHaveBeenCalledTimes(answered ? 1 : 0);
    expect(f.browser).not.toHaveBeenCalled();
  }
);
test('an unanswered outgoing ring expires with both media paths closed', async () => {
  const f = await fixture();
  f.state.serverPeerIds.clear();
  vi.useFakeTimers();
  try {
    const connecting = f.connect();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.controller.hasNativePrivateCall()).toBe(true);
    await vi.advanceTimersByTimeAsync(55001);
    expect(await connecting).toBe(false);
    expect(f.api.bootstrap).not.toHaveBeenCalled();
    expect(f.bridge.startPrivate).not.toHaveBeenCalled();
    expect(f.browser).not.toHaveBeenCalled();
    expect(f.failure).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
