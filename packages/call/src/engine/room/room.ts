import { pendingNativeCaptureCutoff } from '../core/native-capture-cutoff';
import { callPageState } from '../core/call-page.store';
import {
  probeNativeOwner,
  requireBrowserMedia,
  resetNativeOwner,
  waitForOwnerSeat
} from '../services/native-voice-owner';
import { probeNativePrivateCall, connectNativePrivateCall } from '../services/native-private-call';
import { resetMediaOwners } from '../core/media-owners';
import { getCallPorts, getInstalledCallPorts } from '../ports';
import { t } from '@voiceroom/ui-kit/i18n';
import { useStartUiStore } from '../core/start-ui.store';
import { useVoiceSessionStore } from '../core/voice-session.store';
import { state } from '../core/room-runtime.store';
import { showToast } from '../ui/toast';
import { showNativeFallbackNotice } from '../ui/native-fallback-notice';
import { checkRoomExists, roomCheckIsFresh } from '../net/api';
import { finishJoinTiming, lastJoinStage, markJoinStage, startJoinTiming } from './join-timing';
import { postState } from './presence';
import { wait } from '../core/utils';
import { getRoomShell, isRoomEmbedded } from '../core/embed';
import { CALL_FEEDBACK_MAX_DURATION_S } from '@voiceroom/shared/contracts/feedback';
import { getDisplayName, updateNameStatuses } from '../ui/names';
import { resetConnectionStatus, setServerConnectionStatus, setVoiceConnectionStatus } from '../ui/status';
import { watch } from 'vue';
import {
  applyServerMicrophoneMute,
  resetPushToTalkState,
  syncDeferredBrowserMicrophone,
  syncMicrophoneControls
} from '../ui/controls';
import { stopLocalScreenStream } from '../services/screen-share-service';
import { stopLocalCamera } from '../services/camera-service';
import { closeScreenView, refreshScreenStage } from '../ui/screen-view';
import { createParticipant, markHatDrop, removeAudioElements, updatePeerStatus } from './participants';
import {
  connectNativeOwner,
  connectLiveKitRoom,
  disconnectLiveKitRoom,
  syncRemoteVideoVisibility
} from '../services/livekit-service';
import { formatJoinError, LiveKitTransportError } from './join-error';
import { loadLiveKitClient } from '../media/livekit-runtime';
import {
  describeMicrophoneError,
  getLocalMicrophoneCapture,
  stopMicrophoneCapture
} from '../services/microphone-service';
import { attachMeter, startMeters, stopMeters } from '../media/meters';
import { startPeerLatencyStats, stopPeerLatencyStats } from './stats';
import {
  nativeVoiceTelemetryForReport,
  resumeNativeVoiceAfterReconnect,
  syncNativeVoiceReceive
} from '../services/native-voice-receive';
import { relieveVideo } from '../services/video-relief';
import { clearAllPeerJoinCues, clearStreamViewerCues, playPeerCue, preloadRoomCues } from '../media/cues';
import { cancelScreenSourcePicker } from '../ui/screen-source-picker';
import { syncDesktopGlobalHotkeys } from '../services/desktop-hotkey-service';
import {
  clearGateSwitchTimer,
  closeDevicePopover,
  closeCameraPopover,
  closeOutputPopover,
  refreshDevices,
  acquireMicrophoneForJoin,
  attachMicrophoneOutcome,
  isAwaitingMicrophonePermission,
  disposePreparedMicrophoneForJoin,
  canAdmitAutomaticMicrophoneAction,
  invalidateMicrophoneActions,
  startMicrophoneCall,
  setMicrophoneRecoveryObserver,
  requestAutomaticMicrophoneConnectionReplacement,
  refreshMicrophoneLevelMeter,
  relieveNoiseSuppression,
  reopenMicrophone,
  watchLocalMicrophone
} from '../ui/devices';
import { startCpuPressureWatch, stopCpuPressureWatch } from '../services/cpu-pressure';
import { noteCpuPressure, startCallStrainWatch, stopCallStrainWatch } from './call-strain';
import { canRecoverMic, startMicSendWatch, stopMicSendWatch } from './mic-send';
import {
  noteCaptureRecovery,
  processingReliefForPoll,
  startCaptureDiagnostics,
  stopCaptureDiagnostics
} from './capture-diagnostics';
import {
  finishCallQuality,
  type CallQualitySummary,
  recordCpuPressure,
  recordPeerCount,
  startCallQuality
} from './call-quality';
import { GATE_THRESHOLD_MIN_DB } from '../core/config';
import { resolveRoomEntryName } from './room-entry';
import { createVoiceEventHandler } from './voice-events';
import { createProcessingReliefRecorder } from './processing-relief';
import { isMicrophoneShownMuted, hasMicrophoneCaptureIntent } from '../core/microphone-mute';
import type { MicrophoneCapture } from '../core/types';
import {
  cancelRoomRecovery,
  markRoomVoiceFailed,
  abandonOptionalLiveKitReplacement,
  notifyRoomAppConnection,
  notifyRoomNetworkOffline,
  notifyRoomNetworkOnline,
  refreshRoomAppSnapshot,
  requestLiveKitReplacement,
  notifyLiveKitReconciled,
  startRoomRecovery,
  subscribeRoomRecoveryTransitions
} from '../recovery/room-recovery';

import { createLogger, errorContext } from '../diagnostics';
import { classifyRecoveryFailure } from '../recovery/realtime-recovery';
import type { RunNativeHandoff } from '../transport';
import type { PrivateSeat } from '../native-private-api';

const log = createLogger('room');

let voiceJoinSent = false;
let stopVideoVisibilitySync: (() => void) | null = null;
let joinAttemptGeneration = 0;
let voiceReconnectGeneration: number | null = null;
let activeJoinAttempt: Promise<void> | null = null;
let finishJoinTelemetry: ((outcome: 'failure' | 'cancel') => void) | null = null;

const handleVoiceEvent = createVoiceEventHandler({
  leaveRoom: () => {
    const retryFailed = state.connecting && voiceReconnectGeneration === joinAttemptGeneration;
    finishJoinTelemetry?.('failure');
    leaveRoom();
    if (retryFailed) markRoomVoiceFailed();
  },
  showModeration: (reason) => showRoomModerationScreen(reason),
  showElsewhere: () => showCallElsewhere(),
  showNotFound: () => showRoomNotFound()
});

function isCurrentJoinAttempt(generation: number): boolean {
  return generation === joinAttemptGeneration;
}

export function showStartScreen(): void {
  callPageState().$patch({ screen: 'start' });
  document.title = 'VoiceRoom';
  updateNameStatuses();
}

export async function showRoomRoute(): Promise<boolean> {
  callPageState().$patch({ screen: 'checking' });

  const exists = await checkRoomExists(state.roomId);
  if (!exists) {
    showRoomNotFound();
    return false;
  }

  const entryGate = await resolveRoomEntryName();
  if (entryGate === 'failure') {
    showRoomEntryFailure();
    return false;
  }

  showRoomScreen();
  refreshDevices().catch(() => {});
  return true;
}

// The room heading (title and code) is rendered reactively by
// RoomTopbar.svelte from the room state. Only the document title — a side effect
// outside the component tree — stays here; it runs on screen entry and rename.
export function refreshRoomHeading(): void {
  const heading = state.roomName || state.roomId;
  document.title = `${heading} · VoiceRoom`;
}

export function showRoomScreen(): void {
  callPageState().$patch({ screen: 'room' });
  refreshRoomHeading();
  resetConnectionStatus();

  updateNameStatuses();
  refreshScreenStage();
}

export function showRoomEntryFailure(): void {
  leaveRoom();
  callPageState().$patch({ screen: 'entry-error' });
  document.title = t('Не удалось проверить вход · VoiceRoom');
}

export function showRoomNotFound(): void {
  finishJoinTelemetry?.('failure');
  leaveRoom();
  callPageState().$patch({ screen: 'not-found' });
  document.title = t('Комната не найдена · VoiceRoom');
  useStartUiStore().missingRoomCode = state.roomId || state.missingRoomLabel || 'room';
}

function showRoomModerationScreen(reason: 'banned' | 'kicked'): void {
  finishJoinTelemetry?.('failure');
  leaveRoom();
  const nextSession = getCallPorts().identity.rotateCredentials(state.roomId);
  state.peerId = nextSession.peerId;
  state.sessionToken = nextSession.sessionToken;
  state.moderationReason = reason;
  callPageState().$patch({ screen: 'moderation' });
  document.title = reason === 'banned' ? t('Доступ к комнате закрыт · VoiceRoom') : t('Вы исключены · VoiceRoom');
}

// The person joined this room from another tab or device; the seat's
// credentials stay, so this tab can take the call back.
function showCallElsewhere(): void {
  finishJoinTelemetry?.('failure');
  playPeerCue('leave');
  leaveRoom();
  callPageState().$patch({ screen: 'elsewhere' });
  document.title = t('Звонок продолжается в другом месте · VoiceRoom');
  // The lobby may be showing something else than this room.
  if (isRoomEmbedded()) showToast(t('Вы подключились к звонку в другой вкладке или на другом устройстве'));
}

/** Moves the call from the other tab or device back to this one. */
export async function moveCallHere(): Promise<void> {
  if (callPageState().screen !== 'elsewhere') return;
  showRoomScreen();
  await joinRoom(undefined, undefined, undefined, true);
}

export async function joinRoom(
  event?: Event,
  onMissingMicrophone?: () => void,
  onPrivateSeatRotated?: (seat: PrivateSeat) => void,
  explicit = Boolean(event)
): Promise<void> {
  event?.preventDefault();
  if (state.joined || state.connecting) return;

  preloadRoomCues();
  const generation = ++joinAttemptGeneration;
  const attempt = performJoinRoom(generation, explicit, onMissingMicrophone, onPrivateSeatRotated);
  activeJoinAttempt = attempt;
  try {
    await attempt;
  } finally {
    if (activeJoinAttempt === attempt) activeJoinAttempt = null;
  }
}

export async function reconnectRoomVoice(): Promise<void> {
  if (!state.voiceRecoveryFailed || state.connecting || callPageState().screen !== 'room') return;

  const roomId = state.roomId;
  const muted = state.muted;
  leaveRoom();
  state.muted = muted;
  state.voiceRecoveryFailed = true;
  const generation = joinAttemptGeneration + 1;
  voiceReconnectGeneration = generation;
  try {
    await joinRoom();
  } finally {
    if (voiceReconnectGeneration === generation) voiceReconnectGeneration = null;
    if (
      isCurrentJoinAttempt(generation) &&
      state.roomId === roomId &&
      callPageState().screen === 'room' &&
      !state.joined
    )
      markRoomVoiceFailed();
  }
}

async function performJoinRoom(
  generation: number,
  explicit: boolean,
  onMissingMicrophone?: () => void,
  onPrivateSeatRotated?: (seat: PrivateSeat) => void
): Promise<void> {
  const isCurrent = (): boolean => isCurrentJoinAttempt(generation);
  const reconnectingVoice = voiceReconnectGeneration === generation;
  let pendingMicrophoneCapture: MicrophoneCapture | null = null;
  const startedAt = performance.now();
  // Keep the original attempt's context if navigation or sign-in changes while
  // the microphone/network is pending. Reuse the guest id already sent on joins.
  const roomId = state.callId ? '' : state.roomId;
  const reportedGuestId = getCallPorts().identity.current().feedbackGuestId || '';
  let reported = false;
  const reportOutcome = (outcome: 'success' | 'failure' | 'cancel'): void => {
    if (reported) return;
    reported = true;
    getCallPorts().diagnostics.reportJoinOutcome({
      outcome,
      elapsedMs: Math.round(performance.now() - startedAt),
      stage: lastJoinStage(),
      ...(roomId && { roomId }),
      ...(reportedGuestId ? { reportedGuestId } : {})
    });
    if (finishJoinTelemetry === finishPending) finishJoinTelemetry = null;
  };
  const finishPending = (outcome: 'failure' | 'cancel'): void => reportOutcome(outcome);
  finishJoinTelemetry = finishPending;

  startJoinTiming();
  state.connecting = true;
  state.localConnectionQuality = 'unknown';
  state.localPingMs = null;
  state.localNetwork = { inboundLossPct: null, jitterMs: null, outboundLossPct: null, transport: null };
  state.voiceQuality = null;
  resetConnectionStatus();
  setServerConnectionStatus('connecting');
  setVoiceConnectionStatus('idle');

  try {
    if (state.outputMuted) {
      state.micMutedBeforeOutputMute = state.muted;
      state.muted = true;
    }
    if (state.microphoneMode === 'push-to-talk') state.muted = true;

    // The library downloads while the microphone opens (a permission prompt can
    // take a while), not after the token. A failure here is retried at connect.
    loadLiveKitClient().catch(() => {});
    // Side by side: every step that waits for another is one more round trip
    // for a visitor far from the server.
    const callId = state.callId;
    const waitForPrivateJoin = getCallPorts().transport.waitForPrivateVoiceJoin;
    const probe = callId ? undefined : probeNativeOwner();
    const privateProbe = callId && waitForPrivateJoin ? probeNativePrivateCall() : undefined;
    const candidate = probe && (await probe);
    const privateCandidate = privateProbe && (await privateProbe);
    const deferredMicrophone = !!candidate || !!privateCandidate;
    if (!isCurrent()) return;
    const roomCheck =
      state.callId || roomCheckIsFresh(state.roomId) ? Promise.resolve(true) : checkRoomExists(state.roomId);
    const openingMicrophone = deferredMicrophone
      ? Promise.resolve(null)
      : openJoinMicrophone(isCurrent, onMissingMicrophone, 'initial-browser');
    const discardMicrophone = () =>
      openingMicrophone.then((capture) => {
        if (capture) disposePreparedMicrophoneForJoin(capture);
      });
    let exists: boolean;
    try {
      exists = await roomCheck;
    } catch (error) {
      void discardMicrophone();
      throw error;
    }
    if (!isCurrent() || !exists) {
      void discardMicrophone();
      if (isCurrent()) {
        reportOutcome('failure');
        showRoomNotFound();
      }
      return;
    }
    const microphoneCapture = await openingMicrophone;
    pendingMicrophoneCapture = microphoneCapture;
    if (!isCurrent()) {
      return;
    }
    markJoinStage('microphoneMs');
    if (!deferredMicrophone && !microphoneCapture && !state.microphoneDeferred) {
      state.microphoneMissing = true;
      if (!isAwaitingMicrophonePermission()) onMissingMicrophone?.();
    }
    await refreshDevices().catch((error: unknown) => log.warn('device list failed', errorContext(error)));
    if (!isCurrent()) return;

    const name = getDisplayName();
    state.self = createParticipant({
      id: state.peerId,
      deafened: state.outputMuted,
      isLocal: true,
      joinedAt: Date.now(),
      muted: isMicrophoneShownMuted(),
      name,
      avatarAccent: getCallPorts().identity.current().profile?.avatarAccent || '',
      avatarColorKey: getCallPorts().identity.current().profile?.avatarColorKey || '',
      avatarUrl: getCallPorts().identity.current().profile?.avatarUrl || '',
      hat: getCallPorts().identity.current().profile?.hat ?? null
    });
    markHatDrop(state.self);
    updatePeerStatus(state.self);

    const realtime = getCallPorts().transport.realtime;
    realtime.ensureConnected();
    state.voiceRealtimeTeardown?.();
    const stopServerMute = watch(
      () => state.self?.serverMuted,
      (muted) => {
        if (muted) applyServerMicrophoneMute();
      },
      { flush: 'sync', immediate: true }
    );
    const detachVoiceEvents = realtime.subscribeRoom(state.roomId, (event) => {
      handleVoiceEvent(event).catch((err: unknown) => {
        log.error('voice realtime handler failed', errorContext(err));
      });
    });

    startRoomRecovery(realtime.getConnectionEpoch(), realtime.isConnected(), resumeNativeVoiceAfterReconnect);
    let rosterReady = false;
    let networkOnline = navigator.onLine !== false;
    let refreshAfterOffline = false;
    const nativeFallbackEvents = new EventTarget();
    const rosterAvailable = () => networkOnline && realtime.isConnected() && rosterReady;
    const waitForHandoff = async (needsRoster = true) => {
      const deadline = AbortSignal.timeout(30_000);
      while (isCurrent() && !(networkOnline && realtime.isConnected() && (!needsRoster || rosterReady))) {
        deadline.throwIfAborted();
        await new Promise<void>((resolve) => {
          const wake = () => {
            nativeFallbackEvents.removeEventListener('ready', wake);
            deadline.removeEventListener('abort', wake);
            resolve();
          };
          nativeFallbackEvents.addEventListener('ready', wake);
          deadline.addEventListener('abort', wake);
        });
      }
      if (!isCurrent()) throw Error('Native handoff cancelled');
    };
    const resumeNativeFallback = () => nativeFallbackEvents.dispatchEvent(new Event('ready'));
    const runNativeHandoff: RunNativeHandoff = async (action, options) => {
      await waitForHandoff(options?.privateSeat !== 'adopt');
      try {
        return await action();
      } catch (error) {
        const failure = error instanceof LiveKitTransportError ? error : getCallPorts().transport.failure(error);
        if (rosterAvailable() && (!failure || !classifyRecoveryFailure(failure).retryable)) throw error;
        if (options?.privateSeat === 'rotate') {
          // A lost response can mean the original seat was already replaced.
          // The server can replay the rotation with the same proof and generation.
          await wait(1_000);
          await waitForHandoff(false);
          return action();
        }
        // The helper can detect loss while the app WebSocket still looks open.
        // Require another roster before attempting the server fence again.
        rosterReady = false;
        if (networkOnline && realtime.isConnected()) refreshRoomAppSnapshot();
        await waitForHandoff();
        return action();
      }
    };
    const detachRecoveryTransitions = subscribeRoomRecoveryTransitions(({ trigger, result }) => {
      if (trigger !== 'app_snapshot' || result !== 'accepted') return;
      rosterReady = true;
      resumeNativeFallback();
    });
    // Surface WS drops in the status pill; the snapshot that follows the
    // automatic re-join flips it back to 'connected'.
    const detachConnState = realtime.onStateChange((connected, appEpoch) => {
      setServerConnectionStatus(connected ? 'connecting' : 'reconnecting');
      if (!connected) {
        rosterReady = false;
        void requireBrowserMedia('connection');
      }
      notifyRoomAppConnection(connected, appEpoch);
      if (connected) resumeNativeFallback();
    });
    const handleOffline = () => {
      networkOnline = false;
      refreshAfterOffline = Boolean(requireBrowserMedia('connection'));
      if (refreshAfterOffline) rosterReady = false;
      notifyRoomNetworkOffline();
    };
    const handleOnline = () => {
      networkOnline = true;
      notifyRoomNetworkOnline();
      if (refreshAfterOffline && !rosterReady && realtime.isConnected()) refreshRoomAppSnapshot();
      refreshAfterOffline = false;
      resumeNativeFallback();
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    state.voiceRealtimeTeardown = () => {
      // The normal join tears down its recovery on refusal. Keep the retry action visible.
      cancelRoomRecovery(reconnectingVoice);
      detachRecoveryTransitions();
      nativeFallbackEvents.dispatchEvent(new Event('ready'));
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      stopServerMute();
      detachConnState();
      detachVoiceEvents();
    };
    let explicitSeatJoin = explicit && !callId;
    const joinSeat = () => {
      realtime.join(
        {
          roomId: state.roomId,
          peerId: state.peerId,
          sessionToken: state.sessionToken,
          name,
          ...(explicitSeatJoin && { explicit: true })
        },
        callId
      );
      explicitSeatJoin = false;
    };
    const waitPrivateReceipt = () =>
      callId && waitForPrivateJoin
        ? waitForPrivateJoin(callId, state.sessionToken, AbortSignal.timeout(10_000))
        : undefined;
    const personalSeat = deferredMicrophone ? waitForOwnerSeat() : undefined;
    joinSeat();
    voiceJoinSent = true;
    setServerConnectionStatus('connecting');

    let rotatedBrowserSeat: PrivateSeat | undefined;
    let rotatedBrowserSeatReady = false;
    const openBrowser = async (fresh?: PrivateSeat, entry: BrowserMicrophoneEntry = 'native-fallback') => {
      if (!isCurrent() || state.callId !== callId) return false;
      if (fresh) {
        if (
          !callId ||
          !waitForPrivateJoin ||
          fresh.roomId !== state.roomId ||
          !fresh.peerId ||
          !fresh.seatToken ||
          (rotatedBrowserSeat
            ? fresh.peerId !== rotatedBrowserSeat.peerId || fresh.seatToken !== rotatedBrowserSeat.seatToken
            : fresh.peerId === state.peerId || fresh.seatToken === state.sessionToken)
        )
          return false;
        if (!rotatedBrowserSeat) {
          rotatedBrowserSeat = fresh;
          onPrivateSeatRotated?.(fresh);
          state.sessionToken = fresh.seatToken;
          state.peerId = fresh.peerId;
          if (state.self) state.self.id = fresh.peerId;
          state.serverPeerSyncReady = false;
          rosterReady = false;
          const roster = waitForOwnerSeat();
          joinSeat();
          await Promise.all([roster, waitPrivateReceipt()]);
          rotatedBrowserSeatReady = true;
        } else if (!rotatedBrowserSeatReady) {
          // A retry can reuse only the exact already adopted seat. The room
          // recovery gate has waited for its roster before entering again.
          await waitPrivateReceipt();
          rotatedBrowserSeatReady = true;
        }
        if (!isCurrent() || state.callId !== callId || state.sessionToken !== fresh.seatToken) return false;
      }
      const capture = await openJoinMicrophone(isCurrent, onMissingMicrophone, entry);
      try {
        if (!isCurrent()) return false;
        state.microphoneMissing = !capture && !state.microphoneDeferred;
        if (state.microphoneMissing && !isAwaitingMicrophonePermission()) onMissingMicrophone?.();
        const ok = await connectLiveKitRoom(name, isCurrent, capture);
        if (ok && isCurrent() && capture && state.localStream === capture.stream) {
          watchLocalMicrophone();
          if (state.joined) attachMeter(state.self, state.localStream);
        }
        if (ok && state.joined && isCurrent()) {
          syncDeferredBrowserMicrophone();
          useVoiceSessionStore().setVoiceControlsState({
            muted: isMicrophoneShownMuted(),
            deafened: state.outputMuted
          });
          void postState().catch(() => {});
        }
        return ok;
      } finally {
        if (capture && state.localStream !== capture.stream) disposePreparedMicrophoneForJoin(capture);
      }
    };
    const [readSeat] = await Promise.all([personalSeat, privateCandidate && waitPrivateReceipt()]);
    const seat = readSeat?.();
    if (!isCurrent()) return;
    const failVoice = () => {
      if (!isCurrent()) return;
      reportOutcome('failure');
      leaveRoom();
      state.muted = true;
      markRoomVoiceFailed();
    };
    let connected: boolean;
    if (privateCandidate) {
      connected = await connectNativePrivateCall(privateCandidate, openBrowser, failVoice, runNativeHandoff);
      if (connected && isCurrent()) setVoiceConnectionStatus('connected');
    } else if (candidate && seat?.ownerV2 && seat.stage === 'receive') {
      connected = await connectNativeOwner(
        candidate,
        seat.generation,
        (reason, microphoneCut) => {
          if (reason === 'connection') showNativeFallbackNotice(microphoneCut);
          else
            showToast(
              reason === 'profile'
                ? t('Для выбранных настроек звука используется браузер')
                : t('Для видео и демонстрации экрана используется браузер')
            );
          return openBrowser();
        },
        failVoice,
        runNativeHandoff
      );
      if (connected && isCurrent()) setVoiceConnectionStatus('connected');
    } else {
      connected = candidate
        ? await openBrowser(undefined, 'initial-browser')
        : await connectLiveKitRoom(name, isCurrent, microphoneCapture);
    }
    if (!connected || !isCurrent()) {
      if (microphoneCapture && state.localStream === microphoneCapture.stream) stopLocalStream();
      if (isCurrent()) reportOutcome('failure');
      return;
    }
    if (microphoneCapture && state.localStream === microphoneCapture.stream) watchLocalMicrophone();
    attachMeter(state.self, state.localStream);
    notifyLiveKitReconciled();
    state.joined = true;
    syncDeferredBrowserMicrophone();
    state.voiceRecoveryFailed = false;
    syncNativeVoiceReceive();
    startMicrophoneCall();
    startCaptureDiagnostics();
    setMicrophoneRecoveryObserver(noteCaptureRecovery);
    finishJoinTiming();
    reportOutcome('success');
    useVoiceSessionStore().setConnectedVoiceRoom(state.roomId);
    void syncDesktopGlobalHotkeys(true);
    useVoiceSessionStore().setVoiceSessionTiming({ joinedAt: state.self?.joinedAt ?? Date.now() });
    useVoiceSessionStore().setVoiceControlsState({ muted: isMicrophoneShownMuted(), deafened: state.outputMuted });
    if (isMicrophoneShownMuted() || state.outputMuted) postState().catch(() => {});
    startMeters();
    startPeerLatencyStats();
    // Remote video pauses in the tray, minimized, covered or in a background tab.
    stopVideoVisibilitySync?.();
    stopVideoVisibilitySync = getCallPorts().platform.onVisibilityChange(() => syncRemoteVideoVisibility());
    syncRemoteVideoVisibility();
    // A question still open about an earlier call would now be about this one.
    getCallPorts().feedback.drop();
    startCallQuality();
    recordPeerCount(state.peers.size);
    // Relief comes from the call showing strain (call-strain.ts), not from a busy system alone.
    startCallStrainWatch(() => {
      const recordNoise = createProcessingReliefRecorder();
      const noteNoiseResult = (switched: boolean | null) => {
        if (switched !== null) recordNoise({ kind: 'noise', outcome: switched ? 'applied' : 'failed' });
      };
      void relieveNoiseSuppression().then(noteNoiseResult, () => noteNoiseResult(false));
      void relieveVideo(createProcessingReliefRecorder());
    });
    startMicSendWatch({
      reopen: reopenMicrophone,
      replace: () =>
        requestAutomaticMicrophoneConnectionReplacement(requestLiveKitReplacement, abandonOptionalLiveKitReplacement),
      canRecover: () => canRecoverMic() && canAdmitAutomaticMicrophoneAction(),
      relieve: async () => {
        const recordNoise = createProcessingReliefRecorder();
        const switched = await relieveNoiseSuppression();
        if (switched !== null) recordNoise({ kind: 'noise', outcome: switched ? 'applied' : 'failed' });
        return switched;
      }
    });
    startCpuPressureWatch({
      onState: (pressure, sampledAt) => {
        recordCpuPressure(pressure);
        noteCpuPressure(pressure, sampledAt);
      }
    });
    playPeerCue('join');
  } catch (error) {
    if (!isCurrent()) {
      // leaveRoom already cleaned this attempt's published state. Async capture,
      // token and LiveKit work self-disposes through the generation predicate.
      return;
    }
    reportOutcome('failure');
    log.error('room action failed', errorContext(error));
    const failure = getCallPorts().transport.failure(error);
    const banned = failure?.code === 'room_banned';
    if (!banned) showToast(formatJoinError(error, failure));
    setVoiceConnectionStatus(error instanceof LiveKitTransportError ? 'no-route' : 'error');
    if (voiceJoinSent && state.roomId && state.peerId && state.sessionToken) {
      getCallPorts().transport.realtime.leave({
        roomId: state.roomId,
        peerId: state.peerId,
        sessionToken: state.sessionToken
      });
      voiceJoinSent = false;
    }
    state.voiceRealtimeTeardown?.();
    state.voiceRealtimeTeardown = null;
    state.serverPeerIds.clear();
    resetMediaOwners();
    state.serverPeerSyncReady = false;
    resetNativeOwner();
    await disconnectLiveKitRoom();
    if (reconnectingVoice && !isCurrent()) return;
    state.self = null;
    stopLocalStream();
    if (banned) showRoomModerationScreen('banned');
  } finally {
    if (pendingMicrophoneCapture && state.localStream !== pendingMicrophoneCapture.stream)
      disposePreparedMicrophoneForJoin(pendingMicrophoneCapture);
    if (isCurrent()) state.connecting = false;
  }
}

type BrowserMicrophoneEntry = 'initial-browser' | 'native-fallback';

/**
 * A missing or refused microphone does not keep anyone out of the call: they
 * join to listen, and the microphone button or a plugged-in device adds it.
 */
async function openJoinMicrophone(
  isCurrent: () => boolean,
  onMissingMicrophone: (() => void) | undefined,
  entry: BrowserMicrophoneEntry
): Promise<MicrophoneCapture | null> {
  // Ordinary browser PTT needs a prepared, gated graph for the first keydown.
  // Native fallback can stay listen-only until the user next opens the mic.
  const wantsCapture = () =>
    hasMicrophoneCaptureIntent() ||
    (entry === 'initial-browser' &&
      state.microphoneMode === 'push-to-talk' &&
      !state.outputMuted &&
      !state.self?.serverMuted);
  const permitted = () => isCurrent() && wantsCapture();
  // Set once the join stops waiting for an answer it knows about: the caller
  // then stays quiet about the missing microphone, and this reports the end.
  let held = false;
  const explain = (message: string) => {
    if (!onMissingMicrophone) showToast(message, { duration: 8000 });
    else if (held) onMissingMicrophone();
  };
  const explainRefusal = (error: unknown) => {
    log.warn('joining without a microphone', errorContext(error));
    explain(t('{p0}: вы в комнате без микрофона', { p0: describeMicrophoneError(error) }));
  };
  try {
    if (!permitted()) return null;
    const cutoff = pendingNativeCaptureCutoff();
    if (cutoff && !(await cutoff)) return null;
    if (!permitted()) return null;
    const capture = await acquireMicrophoneForJoin(
      permitted,
      () => explain(t('Микрофон не ответил вовремя: вы в комнате без микрофона')),
      () => {
        if (!onMissingMicrophone)
          showToast(t('Микрофон ещё занят прошлой операцией: вы в комнате без микрофона'), { duration: 8000 });
      },
      {
        isCurrent: () => isCurrent() && !state.outputMuted && !state.self?.serverMuted,
        waiting: (unanswered) => {
          held = true;
          if (unanswered) showToast(t('Разрешите доступ к микрофону: он включится сам'), { duration: 8000 });
        },
        granted: (late) => {
          void attachLateJoinMicrophone(late, isCurrent).catch((error: unknown) =>
            log.warn('late microphone attach failed', errorContext(error))
          );
        },
        failed: explainRefusal
      }
    );
    if (permitted()) return capture;
    if (capture) disposePreparedMicrophoneForJoin(capture);
    return null;
  } catch (error) {
    if (!permitted()) return null;
    explainRefusal(error);
    return null;
  } finally {
    if (isCurrent()) state.microphoneDeferred = !isAwaitingMicrophonePermission() && !wantsCapture();
  }
}

/** Publishing needs the call: a joined one with its media room, or none coming. */
function whenCallSettles(): Promise<void> {
  const settled = () => (state.joined ? Boolean(state.livekitRoom) : !state.connecting);
  if (settled()) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = watch(
      settled,
      (done) => {
        if (!done) return;
        stop();
        resolve();
      },
      { flush: 'sync' }
    );
  });
}

/** The permission came after the join: attach that capture to this same call. */
async function attachLateJoinMicrophone(capture: MicrophoneCapture, isCurrent: () => boolean): Promise<void> {
  try {
    await whenCallSettles();
    if (!isCurrent()) return;
    if ((await attachMicrophoneOutcome({ prepared: capture })) === 'applied') syncMicrophoneControls();
  } finally {
    disposePreparedMicrophoneForJoin(capture);
  }
}

export function leaveRoom(): void {
  const relief = processingReliefForPoll();
  const nativeVoice = nativeVoiceTelemetryForReport();
  resetNativeOwner();
  invalidateMicrophoneActions();
  setMicrophoneRecoveryObserver(null);
  stopCaptureDiagnostics();
  finishJoinTelemetry?.('cancel');
  joinAttemptGeneration += 1;
  cancelRoomRecovery();
  void syncDesktopGlobalHotkeys(false);
  if (
    !state.joined &&
    !state.localStream &&
    !state.localScreenStream &&
    !state.connecting &&
    !voiceJoinSent &&
    !state.voiceRealtimeTeardown
  )
    return;

  const disconnectedRoomId = state.roomId;
  state.connecting = false;
  state.joined = false;
  state.audioUnlockPending = false;
  state.localConnectionQuality = 'unknown';
  state.localPingMs = null;
  state.localNetwork = { inboundLossPct: null, jitterMs: null, outboundLossPct: null, transport: null };
  state.voiceQuality = null;
  clearGateSwitchTimer();
  if (state.roomId && state.peerId && state.sessionToken) {
    getCallPorts().transport.realtime.leave({
      roomId: state.roomId,
      peerId: state.peerId,
      sessionToken: state.sessionToken,
      ...(relief.length ? { relief } : {}),
      ...(nativeVoice && { nativeVoice })
    });
    voiceJoinSent = false;
  }
  state.voiceRealtimeTeardown?.();
  state.voiceRealtimeTeardown = null;
  state.serverPeerIds.clear();
  resetMediaOwners();
  state.serverPeerSyncReady = false;
  disconnectLiveKitRoom().catch((error: unknown) => log.warn('liveKit disconnect failed', errorContext(error)));
  if (state.screenSourceRequest) cancelScreenSourcePicker();
  closeScreenView();
  getCallPorts().host.closeParticipantMenu();
  state.screenCollapsedPeerIds.clear();
  state.screenSubscribedPeerIds.clear();

  for (const peer of state.peers.values()) {
    removeAudioElements(peer);
  }
  state.peers.clear();

  state.self = null;
  stopLocalStream();
  stopLocalScreenStream();
  stopLocalCamera();
  stopMeters();
  stopPeerLatencyStats();
  stopVideoVisibilitySync?.();
  stopVideoVisibilitySync = null;
  stopCpuPressureWatch();
  stopCallStrainWatch();
  stopMicSendWatch();
  const quality = finishCallQuality();
  if (!state.callId) noteFinishedCall(disconnectedRoomId, quality);

  state.muted = false;
  state.microphoneMissing = false;
  state.microphoneDeferred = false;
  state.videoRelieved = false;
  resetPushToTalkState();
  clearAllPeerJoinCues();
  clearStreamViewerCues();
  closeDevicePopover();
  closeOutputPopover();
  closeCameraPopover();
  resetConnectionStatus();
  useVoiceSessionStore().clearConnectedVoiceRoom(disconnectedRoomId);
}

// What "how was the call?" sends along with an answer, should the leave ask it.
function feedbackGuestIdentity(): { guestId?: string } {
  const identity = getCallPorts().identity.current();
  if (identity.kind === 'account') return {};
  const guestId = identity.feedbackGuestId;
  return guestId === undefined ? {} : { guestId };
}

function noteFinishedCall(roomId: string, summary: CallQualitySummary | null): void {
  if (!roomId || !summary) {
    getCallPorts().feedback.finished(null);
    return;
  }
  const { stats } = summary;
  const desktopApp = Boolean(getInstalledCallPorts()?.platform.desktop.runtime?.isDesktop);
  getCallPorts().feedback.finished({
    roomId,
    durationS: Math.min(stats.durationS, CALL_FEEDBACK_MAX_DURATION_S),
    peers: stats.peersMax,
    platform: desktopApp ? 'desktop_app' : getCallPorts().platform.policy().desktopAllowed ? 'browser' : 'mobile',
    quality: {
      rttAvgMs: stats.rttAvgMs,
      inboundLossAvgPct: stats.inboundLossAvgPct,
      outboundLossAvgPct: stats.outboundLossAvgPct,
      jitterAvgMs: stats.jitterAvgMs,
      reconnects: stats.reconnects,
      transport: stats.transport,
      rttMaxMs: stats.rttMaxMs,
      inboundLossMaxPct: stats.inboundLossMaxPct,
      outboundLossMaxPct: stats.outboundLossMaxPct,
      jitterMaxMs: stats.jitterMaxMs,
      cpuPressureMax: stats.cpuPressureMax,
      cpuRelieved: stats.cpuRelieved,
      micDrops: stats.micDrops,
      inboundPackets: stats.inboundPackets,
      inboundLostPackets: stats.inboundLostPackets,
      outboundPackets: stats.outboundPackets,
      outboundLostPackets: stats.outboundLostPackets,
      concealedAvgPct: stats.concealedAvgPct,
      concealedMaxPct: stats.concealedMaxPct,
      appCpuAvgPct: stats.appCpuAvgPct,
      appCpuMaxPct: stats.appCpuMaxPct,
      systemCpuAvgPct: stats.systemCpuAvgPct
    },
    ...feedbackGuestIdentity()
  });
}

function stopLocalStream(): void {
  stopMicrophoneCapture(getLocalMicrophoneCapture());
  state.localStream = null;
  state.localRawStream = null;
  state.micProcessor = null;
  refreshMicrophoneLevelMeter(GATE_THRESHOLD_MIN_DB);
}

export async function handleLeaveButtonClick(): Promise<void> {
  // Read before leaving: leaveRoom forgets who was in the call.
  const roomId = state.roomId;
  const guest = !isRoomEmbedded() && getCallPorts().identity.current().kind === 'guest';
  // The lobby is desktop-only, so leaving on a phone stays on the room page.
  const mobile = !getCallPorts().platform.policy().desktopAllowed;
  if (state.joined || state.localStream || state.connecting) {
    playPeerCue('leave');
    await wait(180);
    leaveRoom();
    getCallPorts().feedback.offer();
  }

  if (isRoomEmbedded()) {
    getRoomShell().roomLeft(roomId);
    return;
  }

  if ((guest || mobile) && roomId) {
    getCallPorts().host.showLeaveScreen({ roomId, isStatic: state.roomIsStatic, guest });
    return;
  }

  getCallPorts().platform.goHome();
}

/**
 * A guest who just created an account comes back to the same room as that
 * account. The session is not swapped in place: that would unmount this call
 * mid-flight and let the lobby offer the desktop app again. Instead the call is
 * left cleanly and the room page reloads signed in, with the in-app mark set so
 * the reload joins in the browser.
 */
export async function rejoinRoomSignedIn(roomId: string): Promise<void> {
  getCallPorts().platform.prepareRoomNavigation('return');
  try {
    if (state.joined || state.localStream || state.connecting) {
      playPeerCue('leave');
      await wait(180);
      leaveRoom();
    }
  } catch (error) {
    log.error('guest register rejoin failed', errorContext(error));
  }
  getCallPorts().platform.navigateToRoom(roomId, 'assign');
}
