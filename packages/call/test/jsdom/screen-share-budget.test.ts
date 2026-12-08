// Starting a screen share asks the server's media budget first: a busy server
// lowers the quality or refuses, and a server that does not answer is no reason
// to lose the stream.

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { MediaGrant } from '@voiceroom/shared/contracts/realtime';
import type { startScreenStartupDiagnostics } from '@voiceroom/call/engine/media/screen-startup-diagnostics';
import type * as MediaGrantModule from '@voiceroom/call/engine/services/media-grant';
import { installWebCallPortsForTest } from '../../../../apps/web/test/helpers/call-ports';

const P = '@voiceroom/call/engine';
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('RTCRtpSender', {});
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

function fakeStream(withAudio = false) {
  const track = {
    kind: 'video',
    readyState: 'live',
    stopped: false,
    stop() {
      this.stopped = true;
    },
    addEventListener() {},
    getSettings: () => ({ width: 1920, height: 1080, frameRate: 60 })
  };
  const audio = {
    kind: 'audio',
    readyState: 'live',
    stop() {
      this.readyState = 'ended';
    }
  };
  return {
    id: 'screen-stream',
    track,
    getTracks: () => (withAudio ? [track, audio] : [track]),
    getVideoTracks: () => [track],
    getAudioTracks: () => (withAudio ? [audio] : [])
  };
}

function noStats(): { availableOutgoingBitrate: number; fps: number } | null {
  return null;
}

async function loadScreenShare(
  grant: MediaGrant | null,
  whileAsking: (state: { joined: boolean }) => void = () => {},
  statsEntries: unknown[] = [],
  statsGate: Promise<void> = Promise.resolve(),
  withAudio = false
) {
  vi.resetModules();
  const state = {
    joined: true,
    connecting: false,
    localScreenStream: null,
    localScreenStats: noStats(),
    localScreenStatsPrevious: null,
    localScreenStatsTimer: 0,
    localScreenPublications: new Map<string, unknown>(),
    localScreenMode: 'games',
    localScreenProfileId: 'balanced-30',
    peerId: 'peer-self1',
    peers: new Map<string, { id: string; viewedScreenPeerId: string }>(),
    screenStarting: false,
    screenStopping: false
  };
  const stream = fakeStream(withAudio);
  const showToast = vi.fn();
  const stopDiagnostics = vi.fn();
  const startDiagnostics = vi.fn((_options: Parameters<typeof startScreenStartupDiagnostics>[0]) => stopDiagnostics);
  // The published screen track answers the stats the monitor asks for.
  const publishLocalScreenTracks = vi.fn(async () => {
    state.localScreenPublications.set('screen', {
      trackSid: 'TR_screen',
      source: 'screen_share',
      track: {
        getRTCStatsReport: async () => {
          await statsGate;
          return { forEach: (visit: (entry: unknown) => void) => statsEntries.forEach(visit) };
        }
      }
    });
  });
  const applyScreenCaptureProfile = vi.fn(async () => {});
  const openScreenShare = vi.fn(async () => ({
    mode: 'games',
    profile: (await import('@voiceroom/call/engine/media/profiles')).getScreenProfile('high-60'),
    stream
  }));
  const askForMedia = vi.fn(async () => {
    whileAsking(state);
    return grant;
  });

  vi.doMock(`${P}/core/room-runtime.store`, () => ({ state }));
  vi.doMock(`${P}/media/screen-startup-diagnostics`, () => ({ startScreenStartupDiagnostics: startDiagnostics }));
  vi.doMock(`${P}/ui/toast`, () => ({ showToast }));
  vi.doMock(`${P}/media/livekit-runtime`, () => ({
    TRACK_SOURCE: { ScreenShare: 'screen_share' },
    loadLiveKitClient: async () => ({})
  }));
  vi.doMock(`${P}/room/presence`, () => ({ postState: async () => {} }));
  vi.doMock(`${P}/services/media-playback-service`, () => ({ setLocalAppAudioSuppressed: () => {} }));
  vi.doMock(`${P}/media/cues`, () => ({ playStreamCue: () => {} }));
  vi.doMock(`${P}/ui/names`, () => ({ getDisplayName: () => 'Self' }));
  vi.doMock(`${P}/services/livekit-service`, () => ({
    publishLocalScreenTracks,
    unpublishLocalScreenTracks: async () => {}
  }));
  vi.doMock(`${P}/services/screen-capture-service`, () => ({
    applyScreenCaptureProfile,
    // The desktop picker settles the profile: here the person picked 1080p 60 FPS.
    openScreenShare
  }));
  vi.doMock(`${P}/services/desktop-screen-audio`, () => ({
    onDesktopScreenAudioLost: () => {},
    stopLocalScreenAudioCapture: () => {}
  }));
  vi.doMock(`${P}/room/participants`, () => ({ updateParticipant: () => {} }));
  vi.doMock(`${P}/core/microphone-mute`, () => ({ isMicrophoneShownMuted: () => false }));
  vi.doMock(`${P}/core/screen-ui.store`, () => ({
    useScreenUiStore: () => ({ getActiveScreenPeer: () => null })
  }));
  vi.doMock(`${P}/ui/screen-view`, () => ({
    hideScreenStage: () => {},
    openLocalStreamPreview: () => {},
    refreshScreenMeta: () => {},
    refreshScreenStage: () => {}
  }));
  vi.doMock(`${P}/services/media-grant`, async () => ({
    ...(await vi.importActual<typeof MediaGrantModule>(`${P}/services/media-grant`)),
    askForMedia
  }));

  await installWebCallPortsForTest();
  const { getCallPorts } = await import('@voiceroom/call/engine/ports');
  const diagnostics = getCallPorts().diagnostics;
  const report = vi.spyOn(diagnostics, 'report').mockResolvedValue(true);
  const service = await import('@voiceroom/call/engine/services/screen-share-service');
  return {
    service,
    state,
    stream,
    showToast,
    publishLocalScreenTracks,
    applyScreenCaptureProfile,
    openScreenShare,
    report,
    askForMedia,
    startDiagnostics,
    stopDiagnostics
  };
}

test.each([true, false])(
  'the picker selects only its actual screen sources for the browser media route (audio: %s)',
  async (withAudio) => {
    const { service, state, stream, publishLocalScreenTracks } = await loadScreenShare(
      null,
      undefined,
      [],
      undefined,
      withAudio
    );
    const owner = await import('@voiceroom/call/engine/services/native-voice-owner');
    const route = vi.spyOn(owner, 'prepareBrowserVideo').mockResolvedValue(false);
    try {
      await service.handleScreenButtonClick();
      expect(route).toHaveBeenCalledWith(withAudio ? ['screen_share', 'screen_share_audio'] : ['screen_share']);
      expect(stream.track.stopped).toBe(true);
      expect(stream.getAudioTracks().every((track) => track.readyState === 'ended')).toBe(true);
      expect(state.localScreenStream).toBeNull();
      expect(publishLocalScreenTracks).not.toHaveBeenCalled();
    } finally {
      route.mockRestore();
    }
  }
);

test('a display capture denial is reported even though it can be a picker dismissal', async () => {
  const { service, openScreenShare, publishLocalScreenTracks, report, state } = await loadScreenShare(null);
  openScreenShare.mockRejectedValueOnce(Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }));

  await service.handleScreenButtonClick();

  expect(publishLocalScreenTracks).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledWith('screen capture interrupted', 'info');
  expect(state.screenStarting).toBe(false);
});

test('a screen share without a video publication reports a startup error and releases capture', async () => {
  const { service, publishLocalScreenTracks, report, showToast, state, stream } = await loadScreenShare(null);
  publishLocalScreenTracks.mockResolvedValueOnce(undefined);

  await service.handleScreenButtonClick();

  expect(report).toHaveBeenCalledWith('screen share failed', 'error');
  expect(state.localScreenStream).toBeNull();
  expect(stream.track.stopped).toBe(true);
  expect(showToast).toHaveBeenCalledWith('Не удалось показать экран', expect.objectContaining({ variant: 'error' }));
});

test('a busy server lowers 1080p 60 FPS to 720p at the same frame rate and says so', async () => {
  const { service, state, showToast, publishLocalScreenTracks, applyScreenCaptureProfile, askForMedia } =
    await loadScreenShare({ roomId: 'room-1', kind: 'screen', granted: true, profileId: 'balanced-60' });

  await service.handleScreenButtonClick();

  expect(askForMedia).toHaveBeenCalledWith('screen', 'high-60');
  expect(applyScreenCaptureProfile).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ id: 'balanced-60' })
  );
  expect(publishLocalScreenTracks).toHaveBeenCalledTimes(1);
  expect(state.localScreenProfileId).toBe('balanced-60');
  expect(state.localScreenMode).toBe('games');
  expect(showToast).toHaveBeenCalledWith('Сервер загружен: стрим идёт в 720p 60 FPS вместо 1080p 60 FPS', {
    duration: 8000
  });
});

test('a full server refuses: the capture stops and nothing is published', async () => {
  const { service, state, stream, showToast, publishLocalScreenTracks } = await loadScreenShare({
    roomId: 'room-1',
    kind: 'screen',
    granted: false,
    reason: 'server_busy'
  });

  await service.handleScreenButtonClick();

  expect(publishLocalScreenTracks).not.toHaveBeenCalled();
  expect(stream.track.stopped).toBe(true);
  expect(state.localScreenStream).toBeNull();
  expect(showToast).toHaveBeenCalledWith(
    'Сервер сейчас загружен, демонстрация недоступна. Попробуйте через пару минут',
    {
      duration: 12000,
      variant: 'error'
    }
  );
});

test('a room at its screen-share limit says how many it runs', async () => {
  const { service, showToast } = await loadScreenShare({
    roomId: 'room-1',
    kind: 'screen',
    granted: false,
    reason: 'room_screens_full',
    maxRoomScreens: 3
  });

  await service.handleScreenButtonClick();

  expect(showToast).toHaveBeenCalledWith(
    'В комнате не больше 3 демонстраций одновременно. Дождитесь, пока одна закончится',
    expect.objectContaining({ variant: 'error' })
  );
});

test('a server that does not answer lets the stream start as asked', async () => {
  const { service, state, publishLocalScreenTracks, applyScreenCaptureProfile } = await loadScreenShare(null);

  await service.handleScreenButtonClick();

  expect(publishLocalScreenTracks).toHaveBeenCalledTimes(1);
  expect(applyScreenCaptureProfile).not.toHaveBeenCalled();
  expect(state.localScreenProfileId).toBe('high-60');
});

test('leaving the room while the server answers stops the capture instead of publishing it', async () => {
  const { service, stream, publishLocalScreenTracks } = await loadScreenShare(
    { roomId: 'room-1', kind: 'screen', granted: true, profileId: 'high-60' },
    (state) => {
      state.joined = false;
    }
  );

  await service.handleScreenButtonClick();

  expect(publishLocalScreenTracks).not.toHaveBeenCalled();
  expect(stream.track.stopped).toBe(true);
});

test('the stream stats read the candidate pair a browser marks as selected, not only nominated', async () => {
  // Firefox flags the pair in use as 'selected' and leaves 'nominated' out.
  vi.stubGlobal('RTCRtpSender', {});
  const { service, state } = await loadScreenShare(
    { roomId: 'room-1', kind: 'screen', granted: true, profileId: 'high-60' },
    () => {},
    [
      { id: 'pair', type: 'candidate-pair', state: 'succeeded', selected: true, availableOutgoingBitrate: 4_000_000 },
      { id: 'out', type: 'outbound-rtp', kind: 'video', bytesSent: 100 }
    ]
  );

  await service.handleScreenButtonClick();

  await vi.waitFor(() => expect(state.localScreenStats?.availableOutgoingBitrate).toBe(4_000_000));
  window.clearInterval(state.localScreenStatsTimer);
});

test('actual zero FPS is not replaced by the requested capture frame rate', async () => {
  vi.stubGlobal('RTCRtpSender', {});
  const { service, state } = await loadScreenShare(null, () => {}, [
    { id: 'out', type: 'outbound-rtp', kind: 'video', framesPerSecond: 0 }
  ]);
  await service.handleScreenButtonClick();
  await vi.waitFor(() => expect(state.localScreenStats?.fps).toBe(0));
  service.stopLocalScreenStream();
});

test('startup diagnostics start on publication and stop immediately when leaving the call', async () => {
  const { service, state, startDiagnostics, stopDiagnostics } = await loadScreenShare(null);
  await service.handleScreenButtonClick();
  expect(startDiagnostics).toHaveBeenCalledWith(
    expect.objectContaining({
      direction: 'send',
      trackId: 'TR_screen',
      profileId: 'high-60'
    })
  );
  service.stopLocalScreenStream();
  expect(stopDiagnostics).toHaveBeenCalledTimes(1);
  expect(state.localScreenStatsTimer).toBe(0);
  expect(state.localScreenStats).toBeNull();
});

test('a pending stats read cannot resurrect stats after the stream stops', async () => {
  const gate = Promise.withResolvers<void>();
  const { service, state } = await loadScreenShare(null, () => {}, [], gate.promise);
  await service.handleScreenButtonClick();
  service.stopLocalScreenStream();
  gate.resolve();
  await vi.waitFor(() => expect(state.localScreenStatsTimer).toBe(0));
  expect(state.localScreenStats).toBeNull();
});

test('a late viewer restarts the bounded sender observation without restarting it on every poll', async () => {
  const { service, state, startDiagnostics, stopDiagnostics } = await loadScreenShare(null);
  await service.handleScreenButtonClick();
  await vi.advanceTimersByTimeAsync(31_000);
  expect(startDiagnostics).toHaveBeenCalledTimes(1);
  state.peers.set('viewer', { id: 'viewer', viewedScreenPeerId: state.peerId });
  await vi.advanceTimersByTimeAsync(1500);
  expect(startDiagnostics).toHaveBeenCalledTimes(2);
  state.peers.set('second', { id: 'second', viewedScreenPeerId: state.peerId });
  await vi.advanceTimersByTimeAsync(3000);
  expect(startDiagnostics).toHaveBeenCalledTimes(2);
  service.stopLocalScreenStream();
  expect(stopDiagnostics).toHaveBeenCalledTimes(2);
});

test('a viewer leaving does not restart the sender observation', async () => {
  const { service, state, startDiagnostics } = await loadScreenShare(null);
  state.peers.set('first', { id: 'first', viewedScreenPeerId: state.peerId });
  state.peers.set('second', { id: 'second', viewedScreenPeerId: state.peerId });
  await service.handleScreenButtonClick();
  await vi.advanceTimersByTimeAsync(31_000);
  state.peers.delete('first');
  await vi.advanceTimersByTimeAsync(1500);
  expect(startDiagnostics).toHaveBeenCalledTimes(1);
  service.stopLocalScreenStream();
});

test('the capture adapter forwards the backend, the capture gap and both backpressure counters, and tolerates a desktop without a pipeline', async () => {
  const { service, startDiagnostics } = await loadScreenShare(null);
  const snapshot = {
    sessionId: 'internal-session',
    framesReceived: 90,
    framesDroppedBackpressure: 2,
    relay: {
      restarts: 3,
      framesDroppedBackpressure: 5,
      pipeline: {
        seq: 1,
        backend: 'dxgi' as const,
        acquired: 1,
        pacingSkips: 0,
        pausedSkips: 0,
        written: 1,
        sumMapUs: 0,
        sumWriteUs: 0,
        maxGapUs: 4200,
        maxMapUs: 0,
        maxWriteUs: 0,
        acquireAttempts: 2
      }
    }
  };
  window.__voiceRoomNativeCaptureStats = () => snapshot;
  await service.handleScreenButtonClick();
  const capture = startDiagnostics.mock.calls[0]?.[0].capture;
  expect(capture?.()).toEqual({ framesReceived: 90, framesDroppedBackpressure: 7, backend: 'dxgi', maxGapUs: 4200 });
  window.__voiceRoomNativeCaptureStats = () => ({ relay: null });
  expect(capture?.()).toEqual({
    framesReceived: undefined,
    framesDroppedBackpressure: 0,
    backend: undefined,
    maxGapUs: undefined
  });
  service.stopLocalScreenStream();
  delete window.__voiceRoomNativeCaptureStats;
});
