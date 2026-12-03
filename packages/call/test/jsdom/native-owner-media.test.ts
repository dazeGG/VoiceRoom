import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { LocalTrackPublication } from 'livekit-client';
import { createPinia, setActivePinia } from 'pinia';
import { state } from '../../src/engine/core/room-runtime.store';
import { NativeOwnerMedia, type NativeOwnerMediaApi } from '../../src/engine/services/native-owner-media';
import { nativeVoiceMediaIdentity } from '@voiceroom/shared/validation';

const parent = {
  roomId: 'room',
  peerId: 'seat',
  sessionToken: 'seat-proof',
  leaseId: 'owner-lease',
  generation: 'generation'
};
const names = {
  TrackPublished: 'published',
  TrackSubscribed: 'subscribed',
  TrackUnsubscribed: 'unsubscribed',
  TrackUnpublished: 'unpublished',
  ParticipantConnected: 'joined',
  ParticipantDisconnected: 'left',
  Reconnecting: 'reconnecting',
  SignalReconnecting: 'signal-reconnecting',
  Disconnected: 'disconnected'
};
const sockets: MediaRoom[] = [];
const identity = (index: number) => nativeVoiceMediaIdentity(parent.peerId, `media-${index}`);
class MediaRoom {
  readonly name = 'sfu-room';
  readonly localParticipant = {
    identity: identity(sockets.length),
    trackPublications: new Map<string, LocalTrackPublication>(),
    setMicrophoneEnabled: vi.fn()
  };
  readonly microphone = {
    source: 'microphone',
    kind: 'audio',
    isDesired: false,
    isSubscribed: false,
    setSubscribed: vi.fn()
  };
  readonly remoteParticipants = new Map([['remote', { trackPublications: new Map([['mic', this.microphone]]) }]]);
  private readonly events = new Map<string, (...args: unknown[]) => void>();
  readonly connect = vi.fn(async () => {});
  readonly disconnect = vi.fn(async () => {});
  constructor() {
    sockets.push(this);
  }
  on(event: string, callback: (...args: unknown[]) => void) {
    this.events.set(event, callback);
  }
  removeAllListeners() {
    this.events.clear();
  }
  emit(event: string) {
    this.events.get(event)?.(undefined, this.microphone);
  }
}
vi.mock('../../src/engine/media/livekit-runtime', () => ({
  loadLiveKitClient: async () => ({ Room: MediaRoom, RoomEvent: names })
}));
const publish = vi.hoisted(() => ({ camera: vi.fn(async () => null), screen: vi.fn(async () => new Map()) }));
vi.mock('../../src/engine/services/livekit/local-publications', () => ({
  publishLocalCameraForRoom: publish.camera,
  publishLocalScreenTracksForRoom: publish.screen
}));

function fixture() {
  const grants = new Map<string, number>();
  const api = {
    admit: vi.fn<NativeOwnerMediaApi['admit']>(async ({ operationId, sources }) => {
      const index = grants.get(operationId) ?? grants.size;
      grants.set(operationId, index);
      return {
        ok: true,
        version: 1,
        ownerLeaseId: parent.leaseId,
        mediaLeaseId: `media-${index}`,
        expiresAt: Date.now() + 60_000,
        identity: identity(index),
        room: 'sfu-room',
        url: 'wss://media.invalid',
        token: 'scoped',
        sources
      };
    }),
    lease: vi.fn<NativeOwnerMediaApi['lease']>(async (_action, { mediaLeaseId }) => ({
      ok: true,
      version: 1,
      ownerLeaseId: parent.leaseId,
      mediaLeaseId,
      expiresAt: Date.now() + 60_000
    }))
  };
  const detach = vi.fn();
  const projection = { bind: vi.fn(() => detach), sync: vi.fn() };
  const failed = vi.fn();
  const media = new NativeOwnerMedia(parent, () => true, failed, api, projection);
  return { api, media, projection, detach, failed };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'MediaStream',
    class {
      getAudioTracks() {
        return [];
      }
    }
  );
  sockets.length = 0;
  vi.clearAllMocks();
  setActivePinia(createPinia());
  Object.assign(state, {
    roomId: parent.roomId,
    peerId: parent.peerId,
    sessionToken: parent.sessionToken,
    callId: undefined
  });
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('receive-only opens one scoped room on demand, binds only media, and renews the child lease', async () => {
  const { media, api, projection, detach } = fixture();
  expect(sockets).toHaveLength(0);
  expect(await Promise.all([media.ensure([]), media.ensure([])])).toEqual([true, true]);
  const socket = sockets[0];
  if (!socket) throw Error('Missing media room');
  expect(api.admit).toHaveBeenCalledOnce();
  expect(api.admit.mock.calls[0]?.[0]).toMatchObject({ ...parent, version: 1, sources: [] });
  expect(socket.connect).toHaveBeenCalledWith('wss://media.invalid', 'scoped', { autoSubscribe: false });
  expect(media.room).toBe(socket);
  expect(state.livekitRoom).toBeNull();
  expect(api.lease.mock.calls[0]).toEqual(['activate', { ...parent, version: 1, mediaLeaseId: 'media-0' }]);
  expect(projection.bind).toHaveBeenCalledBefore(socket.connect);
  expect(socket.connect).toHaveBeenCalledBefore(projection.sync);
  expect(projection.sync).toHaveBeenCalledBefore(api.lease);
  expect(socket.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
  expect(socket.microphone.setSubscribed).not.toHaveBeenCalled();
  socket.microphone.isSubscribed = true;
  socket.emit(names.TrackSubscribed);
  expect(socket.microphone.setSubscribed).toHaveBeenCalledExactlyOnceWith(false);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(api.lease.mock.lastCall?.[0]).toBe('renew');
  expect(await media.retire()).toBe(true);
  expect(api.lease.mock.lastCall?.[0]).toBe('retire');
  expect(detach).toHaveBeenCalledOnce();
  expect(socket.disconnect).toHaveBeenCalledWith(false);
  expect(media.room).toBeUndefined();
});

test('expanding sources waits for the old retirement and restores active media using the existing publishers', async () => {
  const { media, api } = fixture();
  await media.ensure(['camera']);
  const fence = Promise.withResolvers<Awaited<ReturnType<NativeOwnerMediaApi['lease']>>>();
  api.lease.mockImplementationOnce(() => fence.promise);
  const camera = new MediaStream();
  const screen = new MediaStream();
  state.localCameraStream = camera;
  state.localScreenStream = screen;
  const expansion = media.ensure(['camera', 'screen_share', 'screen_share_audio']);
  await vi.advanceTimersByTimeAsync(0);
  expect(api.admit).toHaveBeenCalledTimes(1);
  expect(sockets[0]?.disconnect).toHaveBeenCalledWith(false);
  expect(media.room).toBeUndefined();
  fence.resolve({ ok: true, version: 1, ownerLeaseId: parent.leaseId, mediaLeaseId: 'media-0', expiresAt: Date.now() });
  expect(await expansion).toBe(true);
  expect(api.admit.mock.lastCall?.[0].sources).toEqual(['camera', 'screen_share', 'screen_share_audio']);
  expect(publish.camera).toHaveBeenCalledWith(sockets[1], camera, expect.any(Function));
  expect(publish.screen).toHaveBeenCalledWith(sockets[1], screen, expect.any(Function));
  expect(state.livekitRoom).toBeNull();
  await media.retire();
});

test('retirement during activation never exposes the late companion for publication', async () => {
  const { media, api, projection } = fixture();
  const activation = Promise.withResolvers<Awaited<ReturnType<NativeOwnerMediaApi['lease']>>>();
  api.lease.mockImplementationOnce(() => activation.promise);
  const opening = media.ensure(['camera']);
  await vi.advanceTimersByTimeAsync(0);
  const closing = media.retire();
  expect(sockets[0]?.disconnect).toHaveBeenCalledWith(false);
  activation.resolve({
    ok: true,
    version: 1,
    ownerLeaseId: parent.leaseId,
    mediaLeaseId: 'media-0',
    expiresAt: Date.now() + 60_000
  });
  expect(await opening).toBe(false);
  expect(await closing).toBe(true);
  expect(projection.bind).toHaveBeenCalledOnce();
  expect(media.room).toBeUndefined();
  expect(publish.camera).not.toHaveBeenCalled();
});

test('lost admission and fence responses reuse the original operation and exact lease', async () => {
  const { media, api } = fixture();
  api.admit.mockRejectedValueOnce(Error('lost admission'));
  expect(await media.ensure(['camera'])).toBe(false);
  api.lease.mockRejectedValueOnce(Error('lost fence'));
  expect(await media.retire()).toBe(false);
  expect(await media.retire()).toBe(true);
  expect(api.admit.mock.calls[1]).toEqual(api.admit.mock.calls[0]);
  expect(api.lease.mock.calls[1]).toEqual(api.lease.mock.calls[0]);
  expect(sockets).toHaveLength(0);
});

test('expired renewal shuts local media and requires fallback, private calls never admit', async () => {
  const { media, api, failed } = fixture();
  state.callId = 'private';
  expect(await media.ensure(['camera'])).toBe(false);
  expect(api.admit).not.toHaveBeenCalled();
  state.callId = undefined;
  await media.ensure(['camera']);
  api.lease.mockResolvedValueOnce({
    ok: true,
    version: 1,
    ownerLeaseId: parent.leaseId,
    mediaLeaseId: 'media-0',
    expiresAt: Date.now()
  });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(media.room).toBeUndefined();
  expect(failed).toHaveBeenCalledOnce();
  expect(sockets[0]?.disconnect).toHaveBeenCalledWith(false);
  await media.retire();
});

test('shrinking publication rights fences the old grant and idle releases Chromium until later demand', async () => {
  const { media, api, projection } = fixture();
  expect(await media.ensure(['camera', 'screen_share'])).toBe(true);
  expect(await media.ensure(['screen_share', 'camera'])).toBe(true);
  expect(api.admit).toHaveBeenCalledOnce();
  expect(await media.ensure(['camera'])).toBe(true);
  expect(api.lease.mock.calls.map(([action]) => action)).toEqual(['activate', 'retire', 'activate']);
  expect(api.admit.mock.lastCall?.[0].sources).toEqual(['camera']);
  expect(await media.idle()).toBe(true);
  expect(await media.idle()).toBe(true);
  expect(media.room).toBeUndefined();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(api.lease).toHaveBeenCalledTimes(4);
  expect(projection.bind).toHaveBeenCalledTimes(2);
  expect(await media.ensure([])).toBe(true);
  expect(api.admit.mock.lastCall?.[0].sources).toEqual([]);
  expect(sockets).toHaveLength(3);
  await media.retire();
});
test('a disconnect failure can retry the same socket after the authenticated fence', async () => {
  const { media, api } = fixture();
  await media.ensure([]);
  const socket = sockets[0];
  if (!socket) throw Error('Missing media room');
  socket.disconnect.mockRejectedValueOnce(Error('busy'));
  expect(await media.retire()).toBe(true);
  expect(api.lease.mock.lastCall?.[0]).toBe('retire');
  expect(socket.disconnect).toHaveBeenCalledTimes(2);
});

test('receiver teardown failure cannot prevent socket and server retirement', async () => {
  const { media, api, detach } = fixture();
  await media.ensure([]);
  detach.mockImplementationOnce(() => {
    throw Error('receiver already disconnected');
  });
  expect(await media.retire()).toBe(true);
  expect(sockets[0]?.disconnect).toHaveBeenCalledWith(false);
  expect(api.lease.mock.lastCall?.[0]).toBe('retire');
});
