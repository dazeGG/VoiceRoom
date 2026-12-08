import {
  canTryOwnerRawVideo,
  getBrowserVideoRoom,
  hasOwnerRawVideo,
  prepareBrowserVideo,
  stopOwnerRawVideo,
  tryOwnerRawVideo
} from './native-voice-owner';
import { privateMediaSources, togglePrivateMedia } from './native-private-call';
import { getInstalledCallPorts } from '../ports';
import { t } from '@voiceroom/ui-kit/i18n';
import type { LocalTrackPublication } from 'livekit-client';
import { DEFAULT_SCREEN_STREAM_MODE, SCREEN_STATS_INTERVAL_MS } from '../core/config';
import { state } from '../core/room-runtime.store';
import { showToast } from '../ui/toast';
import { errorMessage, isCaptureCancelled, isSafariBrowser, stopStream, UserFacingError } from '../core/utils';
import {
  createSourceScreenProfile,
  getPreferredScreenVideoCodec,
  SCREEN_DEGRADATION_PREFERENCE,
  getScreenModeForProfile,
  getScreenProfile,
  getScreenProfileForMode
} from '../media/profiles';
import { postState } from '../room/presence';
import { setLocalAppAudioSuppressed } from './media-playback-service';
import { playStreamCue } from '../media/cues';
import { getDisplayName } from '../ui/names';
import { publishLocalScreenTracks, unpublishLocalScreenTracks } from './livekit-service';
import { applyScreenCaptureProfile, openScreenShare } from './screen-capture-service';
import { askForMedia, describeMediaRefusal } from './media-grant';
import { screenProfileBitrate } from '@voiceroom/shared/media-budget';
import { onDesktopScreenAudioLost, stopLocalScreenAudioCapture } from './desktop-screen-audio';
import { isActiveCandidatePair, readRtcStats, type RtcStat } from '../media/rtc-stats';
import { startScreenStartupDiagnostics, type CaptureCounters } from '../media/screen-startup-diagnostics';
import { startScreenSustainedDiagnostics } from '../media/screen-sustained-diagnostics';
import { isScreenVideoPublication } from './livekit/publication-kinds';
import { updateParticipant } from '../room/participants';
import { isMicrophoneShownMuted } from '../core/microphone-mute';
import { hideScreenStage, openLocalStreamPreview, refreshScreenMeta, refreshScreenStage } from '../ui/screen-view';
import { useScreenUiStore } from '../core/screen-ui.store';
import type { ParsedScreenStats, ScreenProfile, ScreenStatsPrevious, ScreenStreamMode } from '../core/types';

import { createLogger, errorContext, reportClientLogs } from '../diagnostics';

const log = createLogger('room:screen-share');
let screenAttempt = 0;
let stopStartupDiagnostics: (() => void) | undefined;
let startupPublicationId = '';
// Sustained observation is per publication; a new viewer never restarts it.
let stopSustainedDiagnostics: (() => void) | undefined;
let sustainedPublicationId = '';
let startupViewers = new Set<string>();
let startupStartedAt = 0;
let screenStatsGeneration = 0;

// The desktop app gave up restarting its stream-audio helper: the picture keeps
// going without sound. Offer a restart, which reopens the picker.
onDesktopScreenAudioLost(() => {
  if (!state.localScreenStream) return;
  showToast(t('Звук стрима пропал'), {
    action: restartScreenShare,
    actionLabel: t('Перезапустить'),
    description: t('Картинка продолжает идти. Перезапустите демонстрацию, чтобы вернуть звук.'),
    duration: 15000,
    variant: 'error'
  });
});

async function restartScreenShare(): Promise<void> {
  const profileId = getSelectedScreenProfileId();
  await stopScreenShare({ quiet: true });
  await startScreenShare(profileId);
}

export async function handleScreenButtonClick(): Promise<void> {
  const privateRoute =
    state.joined &&
    togglePrivateMedia(
      'screen_share',
      privateMediaSources.value.includes('screen_share') ? undefined : getSelectedScreenProfileId()
    );
  if (privateRoute) {
    if (await privateRoute) await postState();
    return;
  }
  if (state.localScreenStream) {
    await stopScreenShare();
    return;
  }

  await startScreenShare(getSelectedScreenProfileId());
}

function getSelectedScreenProfileId(): string {
  return getScreenProfileForMode(state.localScreenMode || DEFAULT_SCREEN_STREAM_MODE, state.localScreenProfileId).id;
}

function applyLocalScreenProfileState(profile: ScreenProfile, mode: ScreenStreamMode): void {
  state.localScreenMode = mode;
  state.localScreenProfileId = profile.id;
  state.localScreenQualityId = profile.qualityId;
  state.localScreenFpsId = profile.fpsId;
}

async function startScreenShare(profileId: string = getSelectedScreenProfileId()): Promise<void> {
  if (!state.joined || state.connecting) {
    showToast(t('Сначала подключитесь к комнате'));
    return;
  }
  if (state.localScreenStream || state.screenStarting || state.screenStopping) return;

  const attempt = ++screenAttempt;
  const self = state.self;
  const current = () => state.joined && state.self === self && screenAttempt === attempt;
  let pending: MediaStream | undefined;
  const surface = state.callId ? 'call' : 'room';
  let stage: 'capture' | 'media-grant' | 'publish' | 'presence' = 'capture';
  let profile = getScreenProfile(profileId);
  state.screenStarting = true;
  try {
    const capture = await openScreenShare(profile);
    const stream = capture.stream;
    pending = stream;
    if (!current()) return;
    profile = capture.profile || profile;
    const [videoTrack] = stream.getVideoTracks();
    if (!videoTrack) {
      throw new UserFacingError(t('Браузер не отдал видео экрана'));
    }

    const mode = capture.mode || getScreenModeForProfile(profile.id);
    // Asked once the picker settled the profile: a busy server may offer a
    // lower one, or refuse. The person's chosen mode stays as it was.
    const seat = state.sessionToken;
    stage = 'media-grant';
    let grant = await askForMedia('screen', profile.id);
    // While the server answered, the person may have left the room or ended
    // the capture from the browser's sharing bar.
    if (!current() || videoTrack.readyState === 'ended') return;
    if (grant && !grant.granted) {
      showToast(describeMediaRefusal(grant), { duration: 12000, variant: 'error' });
      return;
    }
    const audio = stream.getAudioTracks().some((track) => track.readyState !== 'ended');
    const rawProfile = getScreenProfile(grant?.profileId || profile.id);
    const raw =
      !audio &&
      canTryOwnerRawVideo() &&
      ['balanced-30', 'high-30'].includes(rawProfile.id) &&
      (await tryOwnerRawVideo(
        videoTrack,
        {
          source: 'screen',
          width: rawProfile.width,
          height: rawProfile.height,
          maxBitrate: rawProfile.videoBitrate,
          maxFramerate: rawProfile.frameRate
        },
        current
      ));
    const route = raw
      ? undefined
      : prepareBrowserVideo(audio ? ['screen_share', 'screen_share_audio'] : ['screen_share']);
    if (route && !(await route)) return;
    if (!current()) return;
    if (seat !== state.sessionToken) {
      grant = await askForMedia('screen', profile.id);
      if (!current()) return;
      if (grant && !grant.granted) {
        showToast(describeMediaRefusal(grant), { duration: 12000, variant: 'error' });
        return;
      }
    }
    if (!stream.getVideoTracks().some((track) => track.readyState === 'live')) return;
    const room = getBrowserVideoRoom();
    if (route && !room) return;
    stage = 'publish';
    const requestedLabel = profile.label;
    const grantedProfileId = grant?.profileId || profile.id;
    const lowered = screenProfileBitrate(grantedProfileId) < screenProfileBitrate(profile.id);
    if (lowered) {
      profile = getScreenProfile(grantedProfileId);
      await applyScreenCaptureProfile(stream, profile);
    }
    if (!current() || (!raw && getBrowserVideoRoom() !== room)) return;
    profile = createSourceScreenProfile(profile, videoTrack);

    state.localScreenStream = stream;
    pending = undefined;
    applyLocalScreenProfileState(profile, mode);
    state.screenStopping = false;
    setLocalAppAudioSuppressed(false);
    // 'ended' never fires for our own stop(): the OS, the browser's sharing bar,
    // a closed window or a capture helper that gave up ended the share.
    videoTrack.addEventListener('ended', () => {
      if (state.localScreenStream !== stream) return;
      stopScreenShare({ offerRestart: true }).catch((error: unknown) =>
        log.error('screen share failed', errorContext(error))
      );
    });
    if (!raw) await publishLocalScreenTracks();
    if (!current() || state.localScreenStream !== stream) return;
    if (!raw && !findLocalScreenVideoPublication()?.track) throw new UserFacingError(t('Не удалось показать экран'));
    if (!raw) await applyLocalScreenEncodingProfile(profile);
    if (!current() || state.localScreenStream !== stream) return;
    startLocalScreenStatsMonitor();

    stage = 'presence';
    updateParticipant({
      id: state.peerId,
      muted: isMicrophoneShownMuted(),
      name: getDisplayName(),
      screen: true,
      screenAudio: hasScreenAudio(),
      screenProfileId: profile.id,
      screenStreamId: stream.id
    });
    openLocalStreamPreview();
    await postState();

    playStreamCue('start');
    if (lowered) {
      showToast(t('Сервер загружен: стрим идёт в {p0} вместо {p1}', { p0: profile.label, p1: requestedLabel }), {
        duration: 8000
      });
    } else {
      showScreenShareStartedToast(profile);
    }
  } catch (error) {
    if (!current()) return;
    const cancelled = stage === 'capture' && isCaptureCancelled(error);
    // Display capture can use the same error for picker dismissal and denied access.
    const reason = cancelled ? 'screen capture interrupted' : 'screen share failed';
    log[cancelled ? 'info' : 'error'](reason, errorContext(error, { stage, surface }));
    void reportClientLogs(reason, cancelled ? 'info' : 'error').catch(() => {});
    if (state.localScreenStream) {
      await stopScreenShare({ notify: false, quiet: true }).catch((cleanupError: unknown) =>
        log.error('screen share failed', errorContext(cleanupError))
      );
    } else {
      setLocalAppAudioSuppressed(false);
    }
    showToast(
      cancelled ? t('Демонстрация отменена') : errorMessage(error) || t('Не удалось показать экран'),
      cancelled ? undefined : { duration: 12000, variant: 'error' }
    );
  } finally {
    if (pending) {
      const audio = state.localScreenAudioCapture;
      if (audio && pending.getAudioTracks().includes(audio.track)) stopLocalScreenAudioCapture();
      stopStream(pending);
    }
    if (screenAttempt === attempt) state.screenStarting = false;
  }
}

async function stopScreenShare(
  options: { notify?: boolean; offerRestart?: boolean; quiet?: boolean } = {}
): Promise<void> {
  if (!state.localScreenStream || state.screenStopping) return;

  const attempt = screenAttempt;
  state.screenStopping = true;
  try {
    const { notify = true, offerRestart = false, quiet = false } = options;
    const previousStream = state.localScreenStream;
    state.localScreenStream = null;
    stopLocalScreenStatsMonitor({ refresh: false });

    const unpublishing = stopOwnerRawVideo('screen') ?? unpublishLocalScreenTracks(false);
    stopLocalScreenAudioCapture();
    stopStream(previousStream);
    await unpublishing;
    if (attempt !== screenAttempt) return;
    setLocalAppAudioSuppressed(false);

    updateParticipant({
      id: state.peerId,
      muted: isMicrophoneShownMuted(),
      name: getDisplayName(),
      screen: false,
      screenAudio: false,
      screenProfileId: '',
      screenStreamId: ''
    });
    refreshScreenStage();
    if (notify) await postState();
    if (!quiet) {
      playStreamCue('stop');
      showToast(
        t('Демонстрация остановлена'),
        offerRestart && state.joined
          ? {
              action: () => startScreenShare(getSelectedScreenProfileId()),
              actionLabel: t('Показать снова')
            }
          : undefined
      );
    }
  } finally {
    if (attempt === screenAttempt) state.screenStopping = false;
  }
}

function hasScreenAudio(): boolean {
  return Boolean(state.localScreenStream?.getAudioTracks().some((track) => track.readyState !== 'ended'));
}

function showScreenShareStartedToast(profile: ScreenProfile): void {
  if (hasScreenAudio()) {
    showToast(t('Стрим запущен: {p0}, звук включен', { p0: profile.label }));
    return;
  }

  if (isSafariBrowser()) {
    showToast(
      t('Стрим запущен: {p0}, без звука. Safari обычно не дает выбор системного звука для демонстрации.', {
        p0: profile.label
      })
    );
    return;
  }

  showToast(t('Стрим запущен: {p0}, без звука', { p0: profile.label }));
}

export function stopLocalScreenStream(): void {
  void stopOwnerRawVideo('screen');
  screenAttempt++;
  state.screenStarting = false;
  state.screenStopping = false;
  stopLocalScreenStatsMonitor({ refresh: false });
  if (!state.localScreenStream) return;
  stopLocalScreenAudioCapture();
  stopStream(state.localScreenStream);
  state.localScreenStream = null;
  setLocalAppAudioSuppressed(false);
  hideScreenStage();
}

function startLocalScreenStatsMonitor(): void {
  stopLocalScreenStatsMonitor({ refresh: false });
  syncLocalScreenStartupDiagnostics();
  updateLocalScreenStats().catch((error: unknown) => log.warn('screen stats unavailable', errorContext(error)));
  state.localScreenStatsTimer = window.setInterval(() => {
    updateLocalScreenStats().catch((error: unknown) => log.warn('screen stats unavailable', errorContext(error)));
  }, SCREEN_STATS_INTERVAL_MS);
}

function stopLocalScreenStatsMonitor(options: { refresh?: boolean } = {}): void {
  const { refresh = true } = options;
  screenStatsGeneration += 1;
  stopStartupDiagnostics?.();
  stopStartupDiagnostics = undefined;
  startupPublicationId = '';
  stopSustainedDiagnostics?.();
  stopSustainedDiagnostics = undefined;
  sustainedPublicationId = '';
  startupViewers = new Set();
  window.clearInterval(state.localScreenStatsTimer);
  state.localScreenStatsTimer = 0;
  state.localScreenStats = null;
  state.localScreenStatsPrevious = null;
  if (refresh) refreshScreenMeta(useScreenUiStore().getActiveScreenPeer());
}

function syncLocalScreenStartupDiagnostics(): void {
  const publication = findLocalScreenVideoPublication();
  const track = publication?.track;
  if (!publication?.trackSid || !track) return;
  const viewers = [...state.peers.values()]
    .filter((peer) => peer.viewedScreenPeerId === state.peerId)
    .map((peer) => peer.id);
  if (publication.trackSid !== sustainedPublicationId) {
    stopSustainedDiagnostics?.();
    sustainedPublicationId = publication.trackSid;
    stopSustainedDiagnostics = startScreenSustainedDiagnostics({
      direction: 'send',
      trackId: publication.trackSid,
      profileId: state.localScreenProfileId,
      read: () => track.getRTCStatsReport(),
      capture: readNativeCaptureCounters
    });
  }
  const changedPublication = publication.trackSid !== startupPublicationId;
  // A late viewer or a reopened stage may wake dynacast long after publication.
  // Never replace a running 30-second observation just because another viewer joins.
  const newViewer = viewers.some((id) => !startupViewers.has(id));
  startupViewers = new Set(viewers);
  if (!changedPublication && (!newViewer || Date.now() - startupStartedAt < 30_000)) return;
  stopStartupDiagnostics?.();
  startupPublicationId = publication.trackSid;
  startupStartedAt = Date.now();
  stopStartupDiagnostics = startScreenStartupDiagnostics({
    direction: 'send',
    trackId: publication.trackSid,
    profileId: state.localScreenProfileId,
    read: () => track.getRTCStatsReport(),
    capture: readNativeCaptureCounters
  });
}

function readNativeCaptureCounters(): CaptureCounters | undefined {
  const capture = getInstalledCallPorts()?.platform.desktop.captureStats?.();
  if (!capture) return undefined;
  return {
    framesReceived: capture.framesReceived,
    framesDroppedBackpressure:
      (capture.framesDroppedBackpressure ?? 0) + (capture.relay?.framesDroppedBackpressure ?? 0),
    backend: capture.relay?.pipeline?.backend,
    maxGapUs: capture.relay?.pipeline?.maxGapUs
  };
}

async function updateLocalScreenStats(): Promise<void> {
  const stream = state.localScreenStream;
  if (!stream) {
    stopLocalScreenStatsMonitor();
    return;
  }
  if (hasOwnerRawVideo('screen')) return;

  const publication = findLocalScreenVideoPublication();
  const track = publication?.track;
  const generation = screenStatsGeneration;
  const stats = await track?.getRTCStatsReport?.();
  if (generation !== screenStatsGeneration || state.localScreenStream !== stream) return;
  if (findLocalScreenVideoPublication() !== publication) return;
  syncLocalScreenStartupDiagnostics();
  const parsed = parseLocalScreenStats(stats, state.localScreenStatsPrevious);
  const captureStats = readNativeCaptureStats(state.localScreenStatsPrevious);
  const [mediaTrack] = stream.getVideoTracks();
  const settings = mediaTrack?.getSettings?.() || {};

  state.localScreenStats = {
    availableOutgoingBitrate: parsed.availableOutgoingBitrate ?? 0,
    bitrate: parsed.bitrate || track?.currentBitrate || 0,
    captureDropsBackpressure: captureStats.captureDropsBackpressure,
    captureDropsBackpressureDelta: captureStats.captureDropsBackpressureDelta,
    captureFramesReceived: captureStats.captureFramesReceived,
    captureFramesWritten: captureStats.captureFramesWritten,
    capturePixelFormat: captureStats.capturePixelFormat,
    captureRelayRestarts: captureStats.captureRelayRestarts,
    codec: parsed.codec || track?.codec || getPreferredScreenVideoCodec(),
    encoderImplementation: parsed.encoderImplementation || '',
    firCount: parsed.firCount ?? 0,
    firDelta: parsed.firDelta ?? 0,
    // Capture settings describe the requested rate, not frames actually encoded.
    fps: parsed.fps ?? 0,
    framesDropped: parsed.framesDropped ?? 0,
    framesDroppedDelta: parsed.framesDroppedDelta ?? 0,
    framesEncoded: parsed.framesEncoded ?? 0,
    framesSent: parsed.framesSent ?? 0,
    height: parsed.height || settings.height || 0,
    keyFramesEncoded: parsed.keyFramesEncoded ?? 0,
    lossPct: parsed.lossPct ?? null,
    nackCount: parsed.nackCount ?? 0,
    nackDelta: parsed.nackDelta ?? 0,
    pliCount: parsed.pliCount ?? 0,
    pliDelta: parsed.pliDelta ?? 0,
    qualityLimitationReason: parsed.qualityLimitationReason || '',
    qpSum: parsed.qpSum ?? 0,
    rttMs: parsed.rttMs ?? null,
    width: parsed.width || settings.width || 0
  };
  state.localScreenStatsPrevious = parsed.previous ? { ...parsed.previous, ...captureStats.previous } : null;

  const peer = useScreenUiStore().getActiveScreenPeer();
  if (peer?.isLocal) refreshScreenMeta(peer);
}

function findLocalScreenVideoPublication(): LocalTrackPublication | null {
  for (const publication of state.localScreenPublications.values()) {
    if (isScreenVideoPublication(publication)) return publication;
    const track = publication?.track;
    const kind: string | undefined = track?.kind;
    if (kind === 'video' || track?.mediaStreamTrack?.kind === 'video') return publication;
  }
  return null;
}

function readNativeCaptureStats(previous: ScreenStatsPrevious | null): {
  captureDropsBackpressure?: number;
  captureDropsBackpressureDelta?: number;
  captureFramesReceived?: number;
  captureFramesWritten?: number;
  capturePixelFormat?: 'NV12' | 'BGRX' | undefined;
  captureRelayRestarts?: number;
  previous: Partial<ScreenStatsPrevious>;
} {
  const captureStats = getInstalledCallPorts()?.platform.desktop.captureStats;
  if (typeof captureStats !== 'function') {
    return { previous: {} };
  }

  const snapshot = captureStats();
  const captureFramesReceived = Number(snapshot.framesReceived || 0);
  const captureFramesWritten = Number(snapshot.framesWritten || 0);
  const capturePixelFormat =
    snapshot.pixelFormat === 'NV12' || snapshot.pixelFormat === 'BGRX' ? snapshot.pixelFormat : undefined;
  const captureDropsBackpressure =
    Number(snapshot.framesDroppedBackpressure || 0) + Number(snapshot.relay?.framesDroppedBackpressure || 0);
  const captureRelayRestarts = Number(snapshot.relay?.restarts || 0);

  return {
    captureDropsBackpressure,
    captureDropsBackpressureDelta:
      previous?.captureDropsBackpressure === undefined
        ? 0
        : Math.max(0, captureDropsBackpressure - Number(previous.captureDropsBackpressure || 0)),
    captureFramesReceived,
    captureFramesWritten,
    capturePixelFormat,
    captureRelayRestarts,
    previous: {
      captureDropsBackpressure,
      captureFramesReceived,
      captureFramesWritten
    }
  };
}

function parseLocalScreenStats(
  report: RTCStatsReport | undefined,
  previous: ScreenStatsPrevious | null
): ParsedScreenStats {
  const stats = readRtcStats(report);
  let candidatePair: RtcStat | null = null;
  let outbound: RtcStat | null = null;
  let remoteInbound: RtcStat | null = null;

  for (const stat of stats.values()) {
    if (isActiveCandidatePair(stat)) {
      candidatePair = stat;
      continue;
    }

    if (stat.type === 'remote-inbound-rtp' && isVideoStatsReport(stat)) {
      remoteInbound = stat;
      continue;
    }

    if (stat.type !== 'outbound-rtp' || stat.isRemote || !isVideoStatsReport(stat)) continue;
    if (!outbound || (stat.bytesSent || 0) > (outbound.bytesSent || 0)) {
      outbound = stat;
    }
  }

  if (!outbound) return { previous: null };

  const bytesSent = outbound.bytesSent || 0;
  const framesEncoded = outbound.framesEncoded || 0;
  const timestamp = outbound.timestamp || Date.now();
  const elapsedMs = previous?.timestamp ? timestamp - previous.timestamp : 0;
  const bitrate =
    previous && elapsedMs > 0 && bytesSent >= previous.bytesSent
      ? ((bytesSent - previous.bytesSent) * 8 * 1000) / elapsedMs
      : 0;
  const fps =
    outbound.framesPerSecond ??
    (previous && elapsedMs > 0 && framesEncoded >= previous.framesEncoded
      ? ((framesEncoded - previous.framesEncoded) * 1000) / elapsedMs
      : 0);
  const codec = getCodecNameFromStats(outbound, stats);
  const encoderImplementation = outbound.encoderImplementation || '';
  const fractionLost = remoteInbound?.fractionLost;
  const lossPct = fractionLost !== undefined && Number.isFinite(fractionLost) ? fractionLost * 100 : null;
  const roundTripTime = remoteInbound?.roundTripTime;
  const rttMs = roundTripTime !== undefined && Number.isFinite(roundTripTime) ? roundTripTime * 1000 : null;
  const available = candidatePair?.availableOutgoingBitrate;
  const availableOutgoingBitrate =
    available || available === 0 ? available : candidatePair?.estimatedOutgoingBitrate || 0;
  const framesDropped = outbound.framesDropped || 0;
  const firCount = outbound.firCount || 0;
  const nackCount = outbound.nackCount || 0;
  const pliCount = outbound.pliCount || 0;

  return {
    availableOutgoingBitrate,
    bitrate,
    codec,
    encoderImplementation,
    firCount,
    firDelta: previous ? Math.max(0, firCount - Number(previous.firCount || 0)) : 0,
    fps,
    framesDropped,
    framesDroppedDelta: previous ? Math.max(0, framesDropped - Number(previous.framesDropped || 0)) : 0,
    framesEncoded,
    framesSent: outbound.framesSent || 0,
    height: outbound.frameHeight || 0,
    keyFramesEncoded: outbound.keyFramesEncoded || 0,
    lossPct,
    nackCount,
    nackDelta: previous ? Math.max(0, nackCount - Number(previous.nackCount || 0)) : 0,
    pliCount,
    pliDelta: previous ? Math.max(0, pliCount - Number(previous.pliCount || 0)) : 0,
    previous: {
      bytesSent,
      encoderImplementation,
      firCount,
      framesDropped,
      framesEncoded,
      nackCount,
      pliCount,
      timestamp
    },
    qualityLimitationReason: outbound.qualityLimitationReason || '',
    qpSum: outbound.qpSum || 0,
    rttMs,
    width: outbound.frameWidth || 0
  };
}

function isVideoStatsReport(report: RtcStat): boolean {
  return report.kind === 'video' || report.mediaType === 'video';
}

function getCodecNameFromStats(report: RtcStat, stats: Map<string, RtcStat>): string {
  const entry = report.codecId ? stats.get(report.codecId) : undefined;
  const codec = entry?.type === 'codec' ? entry : undefined;
  const mimeType = codec?.mimeType || codec?.mime || '';
  return mimeType.replace(/^video\//i, '').toUpperCase();
}

async function applyLocalScreenEncodingProfile(profile: ScreenProfile): Promise<void> {
  const tasks: Promise<void>[] = [];

  for (const publication of state.localScreenPublications.values()) {
    const track = publication?.track;
    if (!isScreenVideoPublication(publication) && track?.mediaStreamTrack?.kind !== 'video') continue;
    const sender = track?.sender;
    if (sender) tasks.push(applyScreenSenderEncoding(sender, profile));
  }

  await Promise.allSettled(tasks);
}

async function applyScreenSenderEncoding(sender: RTCRtpSender, profile: ScreenProfile): Promise<void> {
  if (!sender?.getParameters || !sender.setParameters) return;

  const parameters = sender.getParameters();
  if (!parameters.encodings?.length) parameters.encodings = [{}];

  const primaryEncoding = getPrimaryScreenEncoding(parameters.encodings);
  if (!primaryEncoding) return;
  primaryEncoding.maxBitrate = profile.videoBitrate;
  primaryEncoding.maxFramerate = profile.frameRate;
  parameters.degradationPreference = SCREEN_DEGRADATION_PREFERENCE;

  await sender.setParameters(parameters);
}

/** The encoding with the highest bitrate; the first one when none has a bitrate. */
function getPrimaryScreenEncoding(encodings: RTCRtpEncodingParameters[]): RTCRtpEncodingParameters | undefined {
  let primary = encodings[0];
  for (const encoding of encodings) {
    if (Number(encoding.maxBitrate || 0) > Number(primary?.maxBitrate || 0)) primary = encoding;
  }
  return primary;
}
