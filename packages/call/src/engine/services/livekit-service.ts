import { hasNativeOwner, resetNativeOwner } from './native-voice-owner';
export { connectNativeOwner } from './native-voice-owner';
import { getCallPorts } from '../ports';
import { t } from '@voiceroom/ui-kit/i18n';
import type { LocalTrackPublication, Room, TrackPublication } from 'livekit-client';
import type { MicrophoneCapture } from '../core/types';
import {
  getLocalMicrophoneCapture,
  isMicrophoneCaptureLive,
  setLocalMicrophoneCapture,
  stopMicrophoneCapture
} from './microphone-service';
import { cancelCaptureProgressObservation } from '../room/mic-send';
import {
  discardPublishedJoinMicrophone,
  dropUnpublishedMicrophone,
  getMicrophoneIntentRevision,
  isOwnedMicrophonePublishPending,
  publishMicrophoneForJoin,
  publishMicrophoneForReplacementRoom,
  republishCurrentMicrophone,
  type MicrophoneActionOutcome
} from '../ui/devices';
import { republishCallRoomE2ee, startCallRoomE2ee, stopCallRoomE2ee } from '../e2ee/call-room-e2ee';
import { microphoneRedMismatch, setCallPeerTakesRed } from './livekit/local-publications';
import { useStartUiStore } from '../core/start-ui.store';
import { state } from '../core/room-runtime.store';
import { setVoiceConnectionStatus } from '../ui/status';
import { resetPeerLatencyBaselines } from '../room/stats';
import { showToast } from '../ui/toast';
import { queueAudioUnlock, syncRemoteAudioPlayback } from './media-playback-service';
import { loadLiveKitClient } from '../media/livekit-runtime';
import { isMicrophoneInputSilent } from '../media/input-silence';
import { setParticipantSpeaking, updateParticipant } from '../room/participants';
import { mediaPeerId } from '../core/media-owners';
import {
  isCurrentRoomRecoveryEpoch,
  notifyLiveKitDisconnected,
  notifyLiveKitReconciled,
  notifyLiveKitReconnecting,
  requestLiveKitReplacement,
  roomRecoverySettled,
  setRoomRecoveryLiveKitAdapter
} from '../recovery/room-recovery';
import type { ReplacementOutcome } from '../recovery/realtime-recovery';
import { LiveKitReconcileGeneration } from '../recovery/livekit-reconcile-generation';
import { recordReconnect } from '../room/call-quality';

import { markJoinStage } from '../room/join-timing';
import { isMicrophonePublication } from './livekit/publication-kinds';
import {
  isNativeVoiceReceiving,
  markNativeVoiceMediaReplaced,
  resetNativeVoiceReceive,
  syncNativeVoiceReceive,
  syncNativeVoiceSpeakers
} from './native-voice-receive';

// The LiveKit side of a call. Other room modules import from here; the files
// under ./livekit are its parts.
export {
  isMicrophonePublication,
  isScreenAudioPublication,
  isScreenPublication,
  isScreenVideoPublication
} from './livekit/publication-kinds';
export { isForcedRelayDiagnostic } from './livekit/transport';
export {
  findFirstLocalPublication,
  findLocalMicrophonePublication,
  publishLocalMicrophone,
  publishLocalScreenTracks,
  replaceLocalMicrophoneTrack,
  syncLocalMicrophonePublicationMuted,
  unpublishLocalMicrophone,
  unpublishLocalScreenTracks
} from './livekit/local-publications';
export {
  syncAuthoritativeScreenPresence,
  syncLiveKitParticipant,
  syncLiveKitParticipantById,
  syncLiveKitParticipants,
  syncLiveKitScreenSubscriptions,
  syncLiveKitVoiceSubscriptions,
  syncRemoteVideoVisibility,
  updateLiveKitPublicationState
} from './livekit/remote-participants';
import {
  LiveKitTransportError,
  connectLiveKitWithFallback,
  isRetryableLiveKitApiFailure,
  logLiveKitTransition,
  requestLiveKitCredentials,
  safeLiveKitCode
} from './livekit/transport';
import {
  MicrophonePublicationCleanupError,
  disposeCandidatePublications,
  ensureLocalCameraPublished,
  ensureLocalMicrophonePublished,
  ensureLocalScreenPublished,
  publishLocalMicrophoneForRoom,
  publishLocalScreenTracksForRoom
} from './livekit/local-publications';
import {
  clearAllScreenSubscriptionRetries,
  createLiveKitParticipant,
  detachRemoteMediaParticipant,
  mayReceive,
  handleLiveKitTrackSubscribed,
  handleLiveKitTrackSubscriptionFailed,
  handleLiveKitTrackUnpublished,
  handleLiveKitTrackUnsubscribed,
  retryDemandedScreenSubscriptions,
  syncLiveKitParticipant,
  syncLiveKitParticipants,
  syncLiveKitPublicationSubscription,
  syncLiveKitVoiceSubscriptions,
  updateLiveKitPublicationState
} from './livekit/remote-participants';

const liveKitReconcileGenerations = new WeakMap<Room, LiveKitReconcileGeneration>();
const pendingInPlaceMicrophones = new WeakMap<Room, Promise<MicrophoneActionOutcome>>();
const followedInPlaceMicrophones = new WeakSet<Promise<MicrophoneActionOutcome>>();

function reconcileGenerationFor(room: Room): LiveKitReconcileGeneration {
  const existing = liveKitReconcileGenerations.get(room);
  if (existing) return existing;
  const generation = new LiveKitReconcileGeneration();
  liveKitReconcileGenerations.set(room, generation);
  return generation;
}

/** Why the call was joined without the microphone prepared for it. */
function joinMicrophoneLostMessage(outcome: MicrophoneActionOutcome): string {
  if (outcome === 'timed_out') return t('Микрофон не ответил вовремя: вы в комнате без микрофона');
  if (outcome === 'busy' || outcome === 'coalesced')
    return t('Микрофон ещё занят прошлой операцией: вы в комнате без микрофона');
  return t('Не удалось подключить микрофон: вы в комнате без микрофона');
}

export async function connectLiveKitRoom(
  name: string,
  isCurrent: () => boolean = () => true,
  pendingMicrophone: MicrophoneCapture | null = null
): Promise<boolean> {
  setVoiceConnectionStatus('connecting');

  const credentials = await requestLiveKitCredentials(name, isCurrent);
  if (!isCurrent()) return false;
  markJoinStage('tokenMs');

  const room = await connectLiveKitWithFallback(credentials, isCurrent);
  if (!room || !isCurrent()) return false;
  markJoinStage('connectMs');

  state.livekitRoom = room;
  const eventsBound = await bindLiveKitRoomEvents(room, isCurrent);
  if (!eventsBound || !isCurrent() || state.livekitRoom !== room) {
    await disconnectLiveKitRoomInstance(room);
    return false;
  }

  // The others are heard from here on, not after this client's own microphone
  // has finished publishing; that takes round trips of its own.
  syncLiveKitParticipants(room);

  // Without a microphone the call is joined to listen: nothing to publish.
  const stream = pendingMicrophone?.stream ?? state.localStream;
  if (stream) {
    try {
      const joinResult = pendingMicrophone
        ? await publishMicrophoneForJoin(
            room,
            pendingMicrophone,
            () => isCurrent() && state.livekitRoom === room && isMicrophoneCaptureLive(pendingMicrophone)
          )
        : {
            outcome: 'applied' as const,
            publication: await publishLocalMicrophoneForRoom(
              room,
              stream,
              () => isCurrent() && state.livekitRoom === room && state.localStream === stream
            )
          };
      let joinOutcome: MicrophoneActionOutcome = joinResult.outcome;
      let published = joinResult.publication;
      if (!isCurrent() || state.livekitRoom !== room) {
        await disconnectLiveKitRoomInstance(room);
        return false;
      }
      if (pendingMicrophone && published && !isMicrophoneCaptureLive(pendingMicrophone)) {
        await discardPublishedJoinMicrophone(room, published, pendingMicrophone);
        if (!isCurrent() || state.livekitRoom !== room) {
          await disconnectLiveKitRoomInstance(room);
          return false;
        }
        published = null;
        joinOutcome = 'failed';
      }
      if (!published) {
        if (!pendingMicrophone) {
          await disconnectLiveKitRoomInstance(room);
          return false;
        }
        stopMicrophoneCapture(pendingMicrophone);
        state.microphoneMissing = true;
        showToast(joinMicrophoneLostMessage(joinOutcome), { duration: 8000 });
      }
      if (pendingMicrophone && published) {
        state.localMicPublication = published;
        setLocalMicrophoneCapture(pendingMicrophone);
      }
      if (published) markJoinStage('publishMs');
    } catch (error) {
      if (!isCurrent() || state.livekitRoom !== room) {
        await disconnectLiveKitRoomInstance(room);
        return false;
      }
      if (!pendingMicrophone) throw error;
      if (error instanceof MicrophonePublicationCleanupError) {
        stopMicrophoneCapture(pendingMicrophone);
        await disconnectLiveKitRoomInstance(room);
        return false;
      }
      stopMicrophoneCapture(pendingMicrophone);
      state.microphoneMissing = true;
      showToast(t('Не удалось подключить микрофон: вы в комнате без микрофона'), { duration: 8000 });
    }
  }

  if (!isCurrent() || state.livekitRoom !== room) {
    await disconnectLiveKitRoomInstance(room);
    return false;
  }
  // A fenced handover can keep the original browser camera and screen tracks.
  if (state.localScreenStream && !state.screenStarting) {
    await ensureLocalScreenPublished(room, () => isCurrent() && state.livekitRoom === room).catch(() => {
      if (isCurrent() && state.livekitRoom === room) showToast(t('Не удалось показать экран'));
    });
    if (!isCurrent() || state.livekitRoom !== room) return false;
  }
  void republishLocalCamera(room, () => isCurrent() && state.livekitRoom === room);
  syncLiveKitParticipants(room);
  setVoiceConnectionStatus('connected');
  return true;
}

export async function attemptFreshLiveKitReplacement({
  epoch
}: {
  epoch: number;
  attempt: number;
}): Promise<ReplacementOutcome> {
  if (!state.joined || hasNativeOwner()) return { retryable: true, code: 'transport_error' };
  const oldRoom = state.livekitRoom;
  const microphoneStream = state.localStream;
  const microphoneCapture = getLocalMicrophoneCapture();
  const screenStream = state.localScreenStream;
  const roomId = state.roomId;
  const peerId = state.peerId;
  const sessionToken = state.sessionToken;
  const mediaRevision = state.roomMediaRevision;
  const microphoneIntentRevision = getMicrophoneIntentRevision();
  const screenTrackIds =
    screenStream
      ?.getTracks()
      .map((track) => track.id)
      .sort()
      .join(':') ?? '';
  const identityCurrent = () =>
    isCurrentRoomRecoveryEpoch(epoch) &&
    state.joined &&
    state.roomId === roomId &&
    state.peerId === peerId &&
    state.sessionToken === sessionToken &&
    state.roomMediaRevision === mediaRevision &&
    state.localStream === microphoneStream &&
    state.localScreenStream === screenStream &&
    (state.localScreenStream
      ?.getTracks()
      .map((track) => track.id)
      .sort()
      .join(':') ?? '') === screenTrackIds;
  const isCurrent = () => identityCurrent() && state.livekitRoom === oldRoom;
  const sameCall = () =>
    state.joined && state.roomId === roomId && state.peerId === peerId && state.sessionToken === sessionToken;
  let committed = false;
  let candidate: Room | null = null;
  let microphonePublication: LocalTrackPublication | null = null;
  let screenPublications = new Map<string, LocalTrackPublication>();

  try {
    if (oldRoom) reconcileGenerationFor(oldRoom).invalidate();
    const credentials = await requestLiveKitCredentials(state.self?.name || state.peerId, isCurrent);
    if (!isCurrent()) return { retryable: true, code: 'transport_error' };

    candidate = await connectLiveKitWithFallback(credentials, isCurrent);
    if (!candidate || !isCurrent()) return { retryable: true, code: 'transport_error' };
    // The attempt's epoch and streams only decide whether it may still commit. Once
    // it has, they change in the ordinary course of a call (a new capture, a screen
    // share, a later recovery) and the room must keep hearing its events.
    const eventCurrent = () => (committed ? sameCall() : isCurrent());
    if (!(await bindLiveKitRoomEvents(candidate, eventCurrent)) || !isCurrent()) {
      await disconnectLiveKitRoomInstance(candidate);
      return { retryable: true, code: 'transport_error' };
    }

    if (microphoneStream) {
      const microphoneResult = await publishMicrophoneForReplacementRoom(candidate, microphoneStream, isCurrent);
      microphonePublication = microphoneResult.publication;
      if (microphoneResult.outcome === 'busy') {
        await disconnectLiveKitRoomInstance(candidate);
        return { retryable: true, code: 'transport_error' };
      }
    }
    if ((microphoneStream && !microphonePublication) || !isCurrent()) {
      await disconnectLiveKitRoomInstance(candidate);
      return { retryable: true, code: 'transport_error' };
    }
    screenPublications = await publishLocalScreenTracksForRoom(candidate, screenStream, isCurrent);
    if (
      !isCurrent() ||
      getMicrophoneIntentRevision() !== microphoneIntentRevision ||
      (microphoneStream &&
        (state.localRawStream !== microphoneCapture.rawStream || !isMicrophoneCaptureLive(microphoneCapture)))
    ) {
      await disposeCandidatePublications(candidate, screenPublications);
      await disconnectLiveKitRoomInstance(candidate);
      return { retryable: true, code: 'transport_error' };
    }

    // Commit the fully reconciled candidate as one state transition. Until this
    // point its guarded event handlers cannot mutate shared room state.
    committed = true;
    cancelCaptureProgressObservation();
    state.livekitRoom = candidate;
    markNativeVoiceMediaReplaced();
    state.localMicPublication = microphonePublication;
    state.localScreenPublications = screenPublications;
    state.localCameraPublication = null;
    clearAllScreenSubscriptionRetries();
    syncLiveKitParticipants(candidate);
    retryDemandedScreenSubscriptions(candidate);
    syncLiveKitVoiceSubscriptions();
    syncRemoteAudioPlayback();
    setVoiceConnectionStatus('connected');
    void republishLocalCamera(candidate, () => state.livekitRoom === candidate);

    if (oldRoom && oldRoom !== candidate) await disconnectLiveKitRoomInstance(oldRoom);
    logLiveKitTransition('info', { event: 'fresh_replacement', result: 'succeeded' });
    return { ok: true };
  } catch (error) {
    if (candidate && candidate !== state.livekitRoom) {
      await disposeCandidatePublications(candidate, screenPublications);
      await disconnectLiveKitRoomInstance(candidate);
    }
    const failure = getCallPorts().transport.failure(error);
    const status = failure?.status ?? 0;
    const code = failure ? failure.code : error instanceof LiveKitTransportError ? error.code : 'transport_error';
    logLiveKitTransition('warn', { event: 'fresh_replacement', result: 'failed', status, code: safeLiveKitCode(code) });
    return {
      retryable: !failure || isRetryableLiveKitApiFailure(failure),
      status,
      code
    };
  }
}

setRoomRecoveryLiveKitAdapter({ attemptFreshReplacement: attemptFreshLiveKitReplacement });

async function bindLiveKitRoomEvents(room: Room, isCurrent: () => boolean): Promise<boolean> {
  const { RoomEvent } = await loadLiveKitClient();
  if (!isCurrent()) return false;
  const current = () => isCurrent() && state.livekitRoom === room;
  const reconcileGeneration = reconcileGenerationFor(room);

  room.on(RoomEvent.Connected, () => {
    if (!current()) return;
    if (state.voiceConnection !== 'connected') setVoiceConnectionStatus('connecting');
  });
  room.on(RoomEvent.Reconnecting, () => {
    if (!current()) return;
    resetPeerLatencyBaselines();
    reconcileGeneration.invalidate();
    notifyLiveKitReconnecting();
    if (state.joined) recordReconnect();
    if (state.joined || state.connecting) setVoiceConnectionStatus('reconnecting');
  });
  room.on(RoomEvent.Reconnected, () => {
    if (!current()) return;
    resetPeerLatencyBaselines();
    void republishCallRoomE2ee(room);
    const generation = reconcileGeneration.capture();
    if (state.joined || state.connecting) setVoiceConnectionStatus('connected');
    recoverLiveKitRoom(room, current)
      .then(({ reconciled, microphone }) => {
        if (!reconciled || !current() || !reconcileGeneration.isCurrent(generation)) return;
        notifyLiveKitReconciled();
        if (microphone) void followInPlaceMicrophone(room, microphone);
      })
      .catch(() => logLiveKitTransition('warn', { event: 'in_place_reconcile', result: 'failed' }));
  });
  room.on(RoomEvent.Disconnected, () => {
    if (!current()) return;
    resetPeerLatencyBaselines();
    reconcileGeneration.invalidate();
    if (state.joined) {
      recordReconnect();
      setVoiceConnectionStatus('lost');
    }
    notifyLiveKitDisconnected();
  });
  room.on(RoomEvent.ParticipantConnected, (participant) => {
    if (!current()) return;
    syncLiveKitParticipant(participant);
    syncNativeVoiceReceive();
  });
  room.on(RoomEvent.ParticipantDisconnected, (participant) => {
    if (!current()) return;
    detachRemoteMediaParticipant(participant, t('голос переподключается'));
    syncNativeVoiceReceive();
  });
  room.on(RoomEvent.SignalReconnecting, () => {
    if (!current()) return;
    reconcileGeneration.invalidate();
    notifyLiveKitReconnecting();
    if (state.joined || state.connecting) setVoiceConnectionStatus('signal-reconnecting');
  });
  room.on(RoomEvent.SignalConnected, () => {
    if (!current()) return;
    if (state.voiceConnection === 'signal-reconnecting') setVoiceConnectionStatus('connecting');
  });
  room.on(RoomEvent.LocalTrackPublished, (publication) => {
    if (!current()) return;
    if (!isMicrophonePublication(publication)) return;
    if (isOwnedMicrophonePublishPending(room)) return;
    state.localMicPublication = publication;
    setVoiceConnectionStatus('connected');
  });
  room.on(RoomEvent.LocalTrackUnpublished, (publication) => {
    if (!current()) return;
    if (!isMicrophonePublication(publication)) return;
    if (state.localMicPublication !== publication) return;
    state.localMicPublication = null;
    if (state.joined && !state.microphoneMissing) setVoiceConnectionStatus('reconnecting');
  });
  room.on(RoomEvent.TrackSubscriptionFailed, (...args) => {
    if (!current()) return;
    handleLiveKitTrackSubscriptionFailed(...args);
  });
  room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
    if (!current()) return;
    if (room.canPlaybackAudio === false) {
      queueAudioUnlock({ showFallback: true });
      setVoiceConnectionStatus('playback-blocked');
    } else if (state.voiceConnection === 'playback-blocked') {
      state.audioUnlockPending = false;
      useStartUiStore().soundButtonVisible = false;
      setVoiceConnectionStatus('connected');
    }
  });
  room.on(RoomEvent.LocalAudioSilenceDetected, () => {
    if (!current() || state.muted) return;
    const [rawTrack] = state.localRawStream?.getAudioTracks() ?? [];
    if (!rawTrack) return;
    void isMicrophoneInputSilent(rawTrack).then((silent) => {
      if (silent && current() && !state.muted && state.localRawStream?.getAudioTracks()[0] === rawTrack) {
        showToast(t('Микрофон не передает звук'));
      }
    });
  });
  room.on(RoomEvent.TrackPublished, (publication, participant) => {
    if (!current()) return;
    if (!mayReceive(participant, publication)) {
      publication.setSubscribed(false);
      return;
    }
    const peer = createLiveKitParticipant(participant);
    if (!peer) return;
    updateLiveKitPublicationState(peer, publication);
    syncLiveKitPublicationSubscription(peer, publication);
    if (isMicrophonePublication(publication)) syncNativeVoiceReceive();
  });
  room.on(RoomEvent.TrackUnpublished, (publication, participant) => {
    if (!current()) return;
    handleLiveKitTrackUnpublished(publication, participant);
    if (isMicrophonePublication(publication)) syncNativeVoiceReceive();
  });
  const onTrackMuteChanged = (publication: TrackPublication) => {
    if (current() && isMicrophonePublication(publication)) syncNativeVoiceReceive();
  };
  room.on(RoomEvent.TrackMuted, onTrackMuteChanged);
  room.on(RoomEvent.TrackUnmuted, onTrackMuteChanged);
  room.on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
    if (!current()) return;
    handleLiveKitTrackSubscribed(track, publication, participant);
  });
  room.on(RoomEvent.TrackUnsubscribed, (track, publication, participant) => {
    if (!current()) return;
    handleLiveKitTrackUnsubscribed(track, publication, participant);
  });
  room.on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
    if (!current()) return;
    if (isNativeVoiceReceiving()) {
      syncNativeVoiceSpeakers(speakers);
      return;
    }
    const activeIds = new Set(speakers.map(({ identity }) => mediaPeerId(identity)));
    for (const peer of state.peers.values()) {
      if (peer.isLocal || peer.id === state.peerId) continue;
      // Fallback only: this tab's own speaking detector (media/meters) owns the
      // ring once it hears the decoded voice; the server's list is sampled on an
      // interval and lags audible speech.
      if (peer.meter?.detector || peer.analyser) continue;
      setParticipantSpeaking(peer, !peer.muted && !state.outputMuted && activeIds.has(peer.id));
    }
  });
  room.on(RoomEvent.ConnectionQualityChanged, (quality, participant) => {
    if (!current()) return;
    if (!participant) return;
    if (participant.isLocal) {
      state.localConnectionQuality = quality || 'unknown';
      return;
    }
    // The event types it as any participant; the room holds the remote one.
    const remote = room.remoteParticipants.get(participant.identity);
    const peer = remote ? createLiveKitParticipant(remote) : null;
    if (!peer) return;
    peer.connectionQuality = quality || 'unknown';
  });
  room.on(RoomEvent.ParticipantNameChanged, (name, participant) => {
    // A call's names come from the API roster: an E2EE call token lets a participant rename itself in LiveKit.
    if (!current() || state.callId) return;
    const peerId = mediaPeerId(participant.identity);
    if (peerId === participant.identity) updateParticipant({ id: peerId, name: name || peerId });
  });
  if (state.callId)
    void startCallRoomE2ee(room, current, (peerTakesRed) => followCallPeerRed(room, current, peerTakesRed));
  return true;
}

const RED_REPUBLISH_RETRY_MS = 1_000;
const RED_REPUBLISH_ATTEMPTS = 10;

// The peer's key agreement said whether it takes RED. A microphone already out with the other setting goes out
// again, or that peer would hear nothing; another microphone action in progress gets a moment to finish first.
function followCallPeerRed(room: Room, current: () => boolean, peerTakesRed: boolean, attempt = 0): void {
  setCallPeerTakesRed(peerTakesRed);
  const publication = state.localMicPublication;
  if (!current() || !publication || !microphoneRedMismatch(publication)) return;
  void republishCurrentMicrophone(room).then((outcome) => {
    if (!current()) return;
    if (outcome === 'applied') {
      if (state.voiceConnection === 'reconnecting') setVoiceConnectionStatus('connected');
      return;
    }
    if (outcome !== 'busy' && outcome !== 'coalesced') return;
    if (attempt + 1 >= RED_REPUBLISH_ATTEMPTS) {
      logLiveKitTransition('warn', { event: 'call_red_republish', result: 'gave_up' });
      return;
    }
    setTimeout(() => followCallPeerRed(room, current, peerTakesRed, attempt + 1), RED_REPUBLISH_RETRY_MS);
  });
}

export async function disconnectLiveKitRoom(): Promise<void> {
  resetNativeOwner();
  resetNativeVoiceReceive();
  const room = state.livekitRoom;
  if (!room) {
    state.localMicPublication = null;
    state.localScreenPublications.clear();
    return;
  }

  await disconnectLiveKitRoomInstance(room);
}

export async function disconnectLiveKitRoomInstance(room: Room): Promise<void> {
  reconcileGenerationFor(room).invalidate();
  stopCallRoomE2ee(room);
  if (state.livekitRoom === room) {
    clearAllScreenSubscriptionRetries();
    state.livekitRoom = null;
    state.localMicPublication = null;
    state.localCameraPublication = null;
    state.localScreenPublications.clear();
  }

  try {
    room.removeAllListeners?.();
    await room.disconnect(false);
  } catch {
    logLiveKitTransition('warn', { event: 'disconnect', result: 'failed' });
  }
}

// The camera is optional: failing to publish it never fails the call.
async function republishLocalCamera(room: Room, isCurrent: () => boolean): Promise<void> {
  try {
    await ensureLocalCameraPublished(room, isCurrent);
  } catch {
    logLiveKitTransition('warn', { event: 'camera_republish', result: 'failed' });
  }
}

async function recoverLiveKitRoom(
  room: Room,
  isCurrent: () => boolean = () => state.livekitRoom === room
): Promise<{ reconciled: boolean; microphone: Promise<MicrophoneActionOutcome> | null }> {
  // A reconnect is a new transport epoch. A screen SID that exhausted its
  // bounded retry budget on the previous connection must be eligible again;
  // otherwise a transient outage longer than the retry window can strand the
  // publication until the sender republishes it with a new SID.
  clearAllScreenSubscriptionRetries();
  if (!isCurrent()) return { reconciled: false, microphone: null };
  syncLiveKitParticipants(room);
  retryDemandedScreenSubscriptions(room);
  // The microphone has a separate mutation owner. Its mute or SDK publish may
  // never settle; room-wide recovery must progress without cancelling that
  // owner or starting another microphone operation on repeated reconnects.
  let microphone = pendingInPlaceMicrophones.get(room) ?? null;
  if (!microphone) {
    const task = ensureLocalMicrophonePublished(room)
      .catch((): MicrophoneActionOutcome => 'failed')
      .then((outcome) => {
        if (outcome === 'failed') logLiveKitTransition('warn', { event: 'microphone_reconcile', result: 'failed' });
        return outcome;
      })
      .finally(() => {
        if (pendingInPlaceMicrophones.get(room) === task) pendingInPlaceMicrophones.delete(room);
      });
    pendingInPlaceMicrophones.set(room, task);
    microphone = task;
  }
  const failed = { reconciled: false, microphone: null };
  if (!isCurrent()) return failed;
  await ensureLocalScreenPublished(room, isCurrent);
  if (!isCurrent()) return failed;
  await republishLocalCamera(room, isCurrent);
  if (!isCurrent()) return failed;
  syncLiveKitVoiceSubscriptions();
  syncRemoteAudioPlayback();
  return { reconciled: true, microphone };
}

/**
 * The room is reconciled, but its microphone publication failed: nobody hears
 * the live-looking microphone. A new connection publishes it again; if none can
 * be made, the call goes on listen-only and says so.
 */
async function followInPlaceMicrophone(room: Room, microphone: Promise<MicrophoneActionOutcome>): Promise<void> {
  // Repeated reconnects share one republish; one follower decides for it.
  if (followedInPlaceMicrophones.has(microphone)) return;
  followedInPlaceMicrophones.add(microphone);
  if ((await microphone) !== 'failed') return;
  const unpublished = () =>
    state.joined && state.livekitRoom === room && Boolean(state.localStream) && !state.localMicPublication;
  if (!unpublished()) return;
  let replaced = requestLiveKitReplacement();
  if (!replaced) {
    // A recovery already under way may carry the microphone over to a new room.
    const settled = roomRecoverySettled();
    if (settled) {
      await settled;
      if (!unpublished()) return;
      replaced = requestLiveKitReplacement();
    }
  }
  if (replaced) await replaced;
  if (!unpublished()) return;
  dropUnpublishedMicrophone(t('Микрофон не переподключился: вы в комнате без микрофона'));
}
