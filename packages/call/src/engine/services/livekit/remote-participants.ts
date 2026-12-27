import { isCameraOffscreen, observeCameraPresentation } from './camera-presentation';
import { isCallPublicationAllowed } from '../../e2ee/call-room-e2ee';
import { getCallPorts, getInstalledCallPorts } from '../../ports';
// The other people in the call as LiveKit reports them: their participants,
// which of their tracks to subscribe to, and what to do as tracks come and go.
// Screens get a grace period through reconnects before they count as gone.

import { t } from '@voiceroom/ui-kit/i18n';
import { isLiveKitOnlyIdentity } from '@voiceroom/shared/validation';
import { markRaw } from 'vue';
import type { Room, RemoteParticipant, RemoteTrack, RemoteTrackPublication, TrackPublication } from 'livekit-client';
import { state } from '../../core/room-runtime.store';
import { clearPeerJoinCue } from '../../media/cues';
import { attachMeter, detachMeter } from '../../media/meters';
import { loadLiveKitClient } from '../../media/livekit-runtime';
import { getCameraReceiverDemand } from '../../media/camera-receiver-demand';
import { getScreenReceiverDemand } from '../../media/screen-receiver-demand';
import { useParticipantsUiStore } from '../../core/participants-ui.store';
import { useMobileCallUiStore } from '../../core/mobile-call-ui.store';
import { getScreenPublicationPresence } from '../../media/screen-publication-state';
import { createScreenSubscriptionRetryController } from '../../media/screen-subscription-retry';
import {
  applyRemoteScreenCue,
  attachRemoteScreenStream,
  attachRemoteTrack,
  createParticipant,
  detachLiveKitParticipant,
  ensureRemoteAudioElement,
  detachRemoteAudioTrack,
  detachRemoteScreen,
  detachRemoteScreenAudioTrack,
  detachRemoteScreenVideoTrack,
  detachRemoteScreenVideoTracks,
  removePeer,
  updatePeerStatus
} from '../../room/participants';
import { refreshScreenStage, refreshScreenTiles } from '../../ui/screen-view';
import type { Participant } from '../../core/types';
import { subscribeRoomRecoveryTransitions } from '../../recovery/room-recovery';
import { ScreenRecoveryGraceController } from '../../recovery/screen-recovery-grace';

import {
  isCameraPublication,
  isMicrophonePublication,
  isScreenAudioPublication,
  isScreenPublication,
  isScreenVideoPublication
} from './publication-kinds';
import { logLiveKitTransition } from './transport';
import { nativeReceiveRoute } from '../../core/native-receive-route';
import {
  mediaCompanionIdentity,
  mediaOwnerIdentity,
  videoPublisherIdentity,
  mediaParticipantPeerId,
  mediaPeerId
} from '../../core/media-owners';

const screenSubscriptionRetryController = createScreenSubscriptionRetryController();
const screenRecoveryGrace = new ScreenRecoveryGraceController();
const nativePausedMicrophones = new WeakSet<RemoteTrackPublication>();

subscribeRoomRecoveryTransitions((event) => {
  const { epoch, phase } = event;
  if (phase === 'recovering' || phase === 'waiting-app-snapshot' || phase === 'waiting-livekit') {
    screenRecoveryGrace.beginGlobal(epoch);
  } else if (phase === 'healthy') {
    screenRecoveryGrace.endGlobal(false);
  } else if (phase === 'failed' || phase === 'cancelled') {
    screenRecoveryGrace.endGlobal(true);
  }
});

let mixedReceiver: Room | null = null;

/** Chromium receives video and screen audio while Rust owns the room microphone. */
export function bindMixedMediaReceiver(room: Room): () => void {
  mixedReceiver = room;
  const current = (p: RemoteParticipant) => mixedReceiver === room && room.remoteParticipants.get(p.identity) === p;
  const sync = (participant: RemoteParticipant) => {
    if (current(participant)) syncLiveKitParticipant(participant);
  };
  const resync = () => {
    if (mixedReceiver === room) syncLiveKitParticipants(room);
  };
  const disconnected = (p: RemoteParticipant) => {
    if (mixedReceiver === room) detachRemoteMediaParticipant(p);
  };
  const published = (_pub: RemoteTrackPublication, p: RemoteParticipant) => sync(p);
  const unpublished = (pub: RemoteTrackPublication, p: RemoteParticipant) => {
    if (current(p)) handleLiveKitTrackUnpublished(pub, p);
  };
  const subscribed = (track: RemoteTrack, pub: RemoteTrackPublication, p: RemoteParticipant) => {
    if (current(p)) handleLiveKitTrackSubscribed(track, pub, p);
  };
  const unsubscribed = (track: RemoteTrack, pub: RemoteTrackPublication, p: RemoteParticipant) => {
    if (current(p)) handleLiveKitTrackUnsubscribed(track, pub, p);
  };
  room
    .on('participantConnected', sync)
    .on('participantDisconnected', disconnected)
    .on('trackPublished', published)
    .on('trackUnpublished', unpublished)
    .on('trackSubscribed', subscribed)
    .on('trackUnsubscribed', unsubscribed)
    .on('reconnected', resync);
  return () => {
    room
      .off('participantConnected', sync)
      .off('participantDisconnected', disconnected)
      .off('trackPublished', published)
      .off('trackUnpublished', unpublished)
      .off('trackSubscribed', subscribed)
      .off('trackUnsubscribed', unsubscribed)
      .off('reconnected', resync);
    if (mixedReceiver !== room) return;
    for (const p of room.remoteParticipants.values()) {
      unsubscribeAll(p);
      detachRemoteMediaParticipant(p);
    }
    mixedReceiver = null;
  };
}

function isMixedReceiverParticipant(participant: RemoteParticipant): boolean {
  return mixedReceiver?.remoteParticipants.get(participant.identity) === participant;
}

export function mayReceive(participant: RemoteParticipant, publication: RemoteTrackPublication): boolean {
  const id = mediaPeerId(participant.identity, publication.source);
  const mixed = isMixedReceiverParticipant(participant);
  if (mixed && (!id || !state.serverPeerSyncReady || !state.serverPeerIds.has(id))) {
    return false;
  }
  return (
    !!id &&
    id !== state.peerId &&
    isServerKnownRemotePeer(id) &&
    !(mixed && isMicrophonePublication(publication)) &&
    isCallPublicationAllowed(publication)
  );
}

function videoParticipant(peer: Participant) {
  return peer.livekitMediaParticipant ?? peer.livekitParticipant;
}

function isCurrentVideoPublication(peer: Participant, publication: RemoteTrackPublication): boolean {
  const participant = videoParticipant(peer);
  return (
    participant?.trackPublications.get(publication.trackSid) === publication && mayReceive(participant, publication)
  );
}

function releaseVideo(peer: Participant): void {
  peer.livekitMediaParticipant = null;
  peer.cameraStream = null;
  peer.camera = false;
  screenRecoveryGrace.cancel(peer.id);
  detachRemoteScreen(peer);
}

export function detachRemoteMediaParticipant(participant: RemoteParticipant, issue = ''): void {
  const id = mediaParticipantPeerId(participant.identity);
  const peer = id ? state.peers.get(id) : undefined;
  if (!peer) return;
  if (peer.livekitMediaParticipant === participant) releaseVideo(peer);
  if (peer.livekitParticipant === participant) detachLiveKitParticipant(peer, issue);
}

function unsubscribeAll(participant: RemoteParticipant, preserveMicrophone = false): void {
  participant.trackPublications.forEach((publication) => {
    if (preserveMicrophone && isMicrophonePublication(publication)) return;
    clearScreenSubscriptionRetry(publication);
    if (publication.isSubscribed || publication.isDesired) setRemotePublicationSubscribed(publication, false);
  });
}

export function syncLiveKitParticipants(room: Room | null = state.livekitRoom ?? mixedReceiver): void {
  prunePeersOutsideServerList();
  if (!room) return;
  for (const peer of state.peers.values()) {
    const mic = peer.livekitParticipant;
    if (mic && mediaPeerId(mic.identity) !== peer.id) {
      unsubscribeAll(mic);
      detachLiveKitParticipant(peer);
      if (peer.meter) detachMeter(peer);
      peer.stream = null;
    }
    const video = peer.livekitMediaParticipant;
    const publisher = videoPublisherIdentity(peer.id) ?? peer.id;
    if (video && video.identity !== publisher) {
      unsubscribeAll(video, video === peer.livekitParticipant);
      releaseVideo(peer);
    }
  }
  room.remoteParticipants.forEach(syncLiveKitParticipant);
  nativeReceiveRoute.settingsChanged?.();
}

export function syncLiveKitParticipant(participant: RemoteParticipant | null | undefined): Participant | null {
  if (!participant) return null;
  const peer = createLiveKitParticipant(participant);
  if (!peer) {
    unsubscribeAll(participant);
    return null;
  }
  participant.trackPublications.forEach((publication) => {
    if (!mayReceive(participant, publication)) {
      setRemotePublicationSubscribed(publication, false);
      return;
    }
    updateLiveKitPublicationState(peer, publication);
    syncLiveKitPublicationSubscription(peer, publication);
    if (publication.track && publication.isSubscribed) {
      handleLiveKitTrackSubscribed(publication.track, publication, participant);
    }
  });
  return peer;
}

export function createLiveKitParticipant(participant: RemoteParticipant): Participant | null {
  const peerId = mediaParticipantPeerId(participant.identity);
  if (!peerId || peerId === state.peerId || !isServerKnownRemotePeer(peerId)) return null;
  if (
    (isLiveKitOnlyIdentity(participant.identity) || isMixedReceiverParticipant(participant)) &&
    (!state.serverPeerSyncReady || !state.serverPeerIds.has(peerId))
  )
    return null;

  const media = videoPublisherIdentity(peerId);
  const carriesMic = mediaPeerId(participant.identity) === peerId && !isMixedReceiverParticipant(participant);
  const carriesVideo = media === participant.identity || (!isLiveKitOnlyIdentity(participant.identity) && !media);
  const screenPresence = getScreenPublicationPresence(
    [...participant.trackPublications.values()].filter((p) => mayReceive(participant, p)),
    isScreenVideoPublication,
    isScreenAudioPublication
  );
  const peer = createParticipant({
    id: peerId,
    isLocal: false,
    joinedAt: participant.joinedAt ? participant.joinedAt.getTime() : Date.now(),
    name: liveKitParticipantName(participant),
    ...(carriesVideo && {
      screen: screenPresence.active || (!media && participant.isScreenShareEnabled),
      screenAudio: screenPresence.hasAudio
    })
  });
  if (carriesMic) {
    peer.livekitParticipant = markRaw(participant);
    peer.voiceIssue = '';
  }
  if (carriesVideo) peer.livekitMediaParticipant = markRaw(participant);
  updatePeerStatus(peer);
  return peer;
}

function isServerKnownRemotePeer(peerId: string): boolean {
  if (isLiveKitOnlyIdentity(peerId)) return false;
  if (!peerId || peerId === state.peerId) return true;
  return !state.serverPeerSyncReady || state.serverPeerIds.has(peerId);
}

export function currentMediaPeer(participant: RemoteParticipant): Participant | undefined {
  const id = mediaParticipantPeerId(participant.identity);
  const peer = id ? state.peers.get(id) : undefined;
  return peer && (peer.livekitParticipant === participant || peer.livekitMediaParticipant === participant)
    ? peer
    : undefined;
}

export function syncLiveKitParticipantById(peerId: string | undefined): Participant | null {
  const room = state.livekitRoom ?? mixedReceiver;
  if (!peerId || peerId === state.peerId || !room?.remoteParticipants?.get) return null;
  const voice = syncLiveKitParticipant(room.remoteParticipants.get(mediaOwnerIdentity(peerId)));
  const child = mediaCompanionIdentity(peerId);
  return (child && syncLiveKitParticipant(room.remoteParticipants.get(child))) || voice;
}

function prunePeersOutsideServerList(): void {
  if (!state.serverPeerSyncReady) return;

  for (const peerId of state.peers.keys()) {
    if (!state.serverPeerIds.has(peerId)) {
      removePeer(peerId);
      clearPeerJoinCue(peerId);
    }
  }
}

export function updateLiveKitPublicationState(peer: Participant, publication: RemoteTrackPublication): void {
  if (isScreenVideoPublication(publication)) {
    if (peer.screenAuthoritative === false) return;
    screenRecoveryGrace.cancel(peer.id);
    const hadScreen = peer.screen;
    peer.screen = true;
    applyRemoteScreenCue(peer, hadScreen, true);
    updatePeerStatus(peer);
    if (!hadScreen) refreshScreenTiles();
  }
  if (isScreenAudioPublication(publication)) {
    if (peer.screenAuthoritative === false) return;
    screenRecoveryGrace.cancel(peer.id);
    peer.screenAudio = true;
    updatePeerStatus(peer);
  }
  if (isMicrophonePublication(publication)) {
    peer.muted = publication.isMuted;
    peer.voiceIssue = '';
    updatePeerStatus(peer);
  }
  if (isCameraPublication(publication)) {
    peer.camera = true;
  }
}

/**
 * The name a LiveKit participant shows under. The personal SFU gets only the opaque identity, so the guest name
 * comes from presence. A call takes only the roster name: its E2EE token lets a participant rename itself in LiveKit.
 */
export function liveKitParticipantName(participant: { identity: string; name?: string | undefined }): string {
  const peerId = mediaParticipantPeerId(participant.identity) ?? participant.identity;
  const rosterName = state.peers.get(peerId)?.name;
  if (peerId !== participant.identity) return rosterName || peerId;
  if (state.callId) return rosterName || participant.identity;
  return participant.name || rosterName || participant.identity;
}

export function syncLiveKitPublicationSubscription(peer: Participant, publication: RemoteTrackPublication): void {
  if (typeof publication.setSubscribed !== 'function') return;

  if (isMicrophonePublication(publication)) {
    const native = nativeReceiveRoute.active;
    setRemotePublicationSubscribed(publication, native || !state.outputMuted);
    // LiveKit scopes speaker updates to subscribers. Disable RTP forwarding
    // while preserving the subscription that carries the speaker signaling.
    if (native) {
      nativePausedMicrophones.add(publication);
      publication.setEnabled(false);
    } else if (!state.outputMuted && nativePausedMicrophones.delete(publication)) {
      publication.setEnabled(true);
    }
    return;
  }

  if (isCameraPublication(publication)) {
    const subscribed = getInstalledCallPorts()?.mediaPolicy.camera !== false;
    setRemotePublicationSubscribed(publication, subscribed);
    if (!subscribed) return;
    applyRemoteVideoVisibility(peer, publication);
    void applyRemoteCameraDemand(peer, publication);
    return;
  }

  if (isScreenPublication(publication)) {
    const subscribed = shouldSubscribeToScreen(peer);
    if (!subscribed) clearScreenSubscriptionRetry(publication);
    setRemotePublicationSubscribed(publication, subscribed);
    if (subscribed && isScreenVideoPublication(publication)) {
      applyRemoteVideoVisibility(peer, publication);
      void applyRemoteScreenVideoDemand(peer, publication);
    }
    if (subscribed) {
      const attached = attachSubscribedRemoteScreenTrack(peer, publication);
      if (!attached && publication.isSubscribed && publication.track) {
        void scheduleScreenSubscriptionRetry(peer, publication);
      }
    }
  }
}

function attachSubscribedRemoteScreenTrack(peer: Participant, publication: RemoteTrackPublication): boolean {
  if (!isScreenPublication(publication) || publication.isSubscribed === false) return false;

  const track = publication.track;
  const mediaTrack = track?.mediaStreamTrack;
  if (!track || !mediaTrack || mediaTrack.readyState === 'ended') return false;

  attachRemoteScreenStream(peer, screenPublicationStream(peer, track));
  return Boolean(
    peer.screenStream?.getTracks().some((candidate) => candidate === mediaTrack && candidate.readyState !== 'ended')
  );
}

function shouldSubscribeToScreen(peer: Participant): boolean {
  if (peer.screenAuthoritative === false) return false;
  return getRemoteScreenDemand(peer) !== 'hidden';
}

function screenPublicationStream(peer: Participant, track: RemoteTrack): MediaStream {
  // Mixed camera, screen video and screen audio are authorized separately.
  if (mixedReceiver || mediaCompanionIdentity(peer.id)) return new MediaStream([track.mediaStreamTrack]);
  return track.mediaStream || new MediaStream([track.mediaStreamTrack]);
}

function getRemoteScreenDemand(peer: Participant): ReturnType<typeof getScreenReceiverDemand> {
  return getScreenReceiverDemand(peer.id, state.viewedScreenPeerId, state.screenSubscribedPeerIds);
}

async function applyRemoteScreenVideoDemand(peer: Participant, publication: RemoteTrackPublication): Promise<void> {
  if (!isScreenVideoPublication(publication)) return;
  if (!shouldSubscribeToScreen(peer)) return;

  const { VideoQuality } = await loadLiveKitClient();
  if (!shouldSubscribeToScreen(peer) || publication.isDesired === false) return;
  if (!isCurrentVideoPublication(peer, publication)) return;

  const quality = getRemoteScreenDemand(peer) === 'stage' ? VideoQuality.HIGH : VideoQuality.LOW;
  publication.setVideoQuality(quality);
}

function cameraDemandContext(): Parameters<typeof getCameraReceiverDemand>[1] {
  return {
    // A phone draws its own layout; the desktop spotlight under it may be stale.
    focusedPeerId: useMobileCallUiStore().isMobileCallActive()
      ? useMobileCallUiStore().getMobileSpotlightPeerId()
      : useParticipantsUiStore().focusedParticipantId,
    participantCount: state.peers.size + (state.self ? 1 : 0),
    screenOnStage: Boolean(state.viewedScreenPeerId)
  };
}

async function applyRemoteCameraDemand(
  peer: Participant,
  publication: RemoteTrackPublication,
  getContext = cameraDemandContext
): Promise<boolean> {
  if (getInstalledCallPorts()?.mediaPolicy.camera === false) return false;
  const { VideoQuality } = await loadLiveKitClient();
  if (publication.isDesired === false) return false;
  if (!isCurrentVideoPublication(peer, publication)) return false;
  const demand = getCameraReceiverDemand(peer.id, getContext());
  // An overloaded computer decodes the smallest layer of every camera it does not show large.
  const shown = state.videoRelieved && demand !== 'high' ? 'low' : demand;
  publication.setVideoQuality(
    shown === 'high' ? VideoQuality.HIGH : shown === 'medium' ? VideoQuality.MEDIUM : VideoQuality.LOW
  );
  return shown !== demand;
}

/**
 * Remote video (cameras and screens) is received only while someone can see
 * the app: in the tray, minimized or in a background tab the SFU stops sending
 * it. The subscription stays, so the picture is back with the next keyframe as
 * soon as the app is shown, and screen audio and voices keep playing.
 */
function applyRemoteVideoVisibility(peer: Participant, publication: RemoteTrackPublication): void {
  if (!isCameraPublication(publication) && !isScreenVideoPublication(publication)) return;
  if (isCameraPublication(publication) && getInstalledCallPorts()?.mediaPolicy.camera === false) return;
  // setEnabled only works on a publication we subscribe to.
  if (typeof publication.setEnabled !== 'function' || publication.isDesired === false) return;
  const offscreen =
    isCameraPublication(publication) &&
    !mixedReceiver &&
    !nativeReceiveRoute.active &&
    peer.cameraStream &&
    peer.cameraStream.getVideoTracks()[0] === publication.track?.mediaStreamTrack &&
    isCameraOffscreen(peer.cameraStream);
  const visible = getCallPorts().platform.isVisible() && !offscreen;
  if (publication.isEnabled === visible) return;
  publication.setEnabled(visible);
}

export function syncRemoteVideoVisibility(): void {
  for (const peer of state.peers.values()) {
    const participant = videoParticipant(peer);
    participant?.trackPublications.forEach((publication) => {
      if (mayReceive(participant, publication)) applyRemoteVideoVisibility(peer, publication);
    });
  }
}

export function presentRemoteCamera(stream: MediaStream, video?: HTMLVideoElement): () => void {
  return observeCameraPresentation(stream, () => syncRemoteCameraVisibility(stream), video);
}

function syncRemoteCameraVisibility(stream: MediaStream): void {
  for (const peer of state.peers.values()) {
    if (peer.cameraStream !== stream) continue;
    const participant = videoParticipant(peer);
    participant?.trackPublications.forEach((publication) => {
      if (isCameraPublication(publication) && mayReceive(participant, publication)) {
        applyRemoteVideoVisibility(peer, publication);
      }
    });
  }
}

/** Re-picks every camera layer after the layout changed (focus, a screen, a join). */
export async function syncRemoteCameraDemand(): Promise<boolean> {
  const updates: Array<Promise<boolean>> = [];
  let context: ReturnType<typeof cameraDemandContext> | undefined;
  const getContext = (): ReturnType<typeof cameraDemandContext> => (context ??= cameraDemandContext());
  for (const peer of state.peers.values()) {
    videoParticipant(peer)?.trackPublications.forEach((publication) => {
      if (isCameraPublication(publication)) updates.push(applyRemoteCameraDemand(peer, publication, getContext));
    });
  }
  return (await Promise.all(updates)).some(Boolean);
}

export function handleLiveKitTrackSubscriptionFailed(
  trackSid: string,
  participant?: RemoteParticipant,
  error?: number
): void {
  if (!participant) return;
  const publication = participant.trackPublications.get(trackSid);
  if (!publication || !mayReceive(participant, publication)) return;
  const peer = currentMediaPeer(participant) || syncLiveKitParticipant(participant);
  if (!peer) return;

  if (isScreenPublication(publication)) {
    void scheduleScreenSubscriptionRetry(peer, publication, error);
    return;
  }
  if (!isMicrophonePublication(publication)) return;

  peer.voiceIssue = t('голос не подключен');
  updatePeerStatus(peer);
}

async function scheduleScreenSubscriptionRetry(
  peer: Participant,
  publication: RemoteTrackPublication,
  error?: number
): Promise<void> {
  const { SubscriptionError } = await loadLiveKitClient();
  if (error === SubscriptionError.SE_CODEC_UNSUPPORTED) {
    clearScreenSubscriptionRetry(publication);
    logLiveKitTransition('warn', { event: 'screen_subscription', result: 'codec_unsupported' });
    return;
  }
  if (!shouldSubscribeToScreen(peer) || !isCurrentVideoPublication(peer, publication)) {
    clearScreenSubscriptionRetry(publication);
    return;
  }

  screenSubscriptionRetryController.schedule({
    isAttached: () => attachSubscribedRemoteScreenTrack(peer, publication),
    isCurrent: () => isCurrentVideoPublication(peer, publication),
    isDemanded: () => shouldSubscribeToScreen(peer),
    key: publication.trackSid,
    retry: () => {
      publication.setSubscribed(false);
      publication.setSubscribed(true);
      applyRemoteVideoVisibility(peer, publication);
      if (isScreenVideoPublication(publication)) void applyRemoteScreenVideoDemand(peer, publication);
    }
  });
}

function clearScreenSubscriptionRetry(publication: TrackPublication): void {
  screenSubscriptionRetryController.clear(publication.trackSid);
}

export function clearAllScreenSubscriptionRetries(): void {
  screenSubscriptionRetryController.clearAll();
}

export function syncLiveKitScreenSubscriptions(peer: Participant | null): void {
  const participant = peer && videoParticipant(peer);
  if (!peer || !participant) return;

  participant.trackPublications.forEach((publication) => {
    if (isScreenPublication(publication) && mayReceive(participant, publication)) {
      syncLiveKitPublicationSubscription(peer, publication);
    }
  });
}

export function syncLiveKitVoiceSubscriptions(): void {
  const room = state.livekitRoom;
  if (!room) return;

  room.remoteParticipants.forEach((participant) => {
    const peer = currentMediaPeer(participant);
    if (!peer) return;

    participant.trackPublications.forEach((publication) => {
      if (!isMicrophonePublication(publication) || !mayReceive(participant, publication)) return;
      const restoreMeter = nativePausedMicrophones.has(publication);
      syncLiveKitPublicationSubscription(peer, publication);
      ensureRemoteMicrophonePlayback(peer, publication, restoreMeter);
    });
  });
}

function setRemotePublicationSubscribed(publication: RemoteTrackPublication, wanted: boolean): void {
  // An E2EE call takes only encrypted media: a cleartext publication there can only be the server's.
  const subscribed = wanted && isCallPublicationAllowed(publication);
  if (publication.isDesired === subscribed) return;
  publication.setSubscribed(subscribed);
}

export function retryDemandedScreenSubscriptions(room: Room): void {
  room.remoteParticipants.forEach((participant) => {
    const peer = currentMediaPeer(participant);
    if (!peer) return;

    participant.trackPublications.forEach((publication) => {
      if (!isScreenPublication(publication) || !shouldSubscribeToScreen(peer) || !mayReceive(participant, publication))
        return;
      if (attachSubscribedRemoteScreenTrack(peer, publication)) return;
      void scheduleScreenSubscriptionRetry(peer, publication);
    });
  });
}

function ensureRemoteMicrophonePlayback(
  peer: Participant,
  publication: RemoteTrackPublication,
  restoreMeter: boolean
): void {
  if (!isMicrophonePublication(publication)) return;
  if (state.outputMuted || nativeReceiveRoute.active) return;

  const track = publication.track;
  const mediaTrack = track?.mediaStreamTrack;
  if (!mediaTrack || mediaTrack.kind !== 'audio' || mediaTrack.readyState === 'ended') return;
  if (publication.isSubscribed === false) return;

  peer.voiceIssue = '';
  const stream = track.mediaStream || new MediaStream([mediaTrack]);
  peer.stream = markRaw(stream);
  peer.micReceiver = track.receiver ? markRaw(track.receiver) : peer.micReceiver;
  ensureRemoteAudioElement(peer, mediaTrack, track.receiver);
  if (restoreMeter && peer.meter?.track !== mediaTrack) attachMeter(peer, new MediaStream([mediaTrack]));
  updatePeerStatus(peer);
}

export function handleLiveKitTrackSubscribed(
  track: RemoteTrack,
  publication: RemoteTrackPublication,
  participant: RemoteParticipant
): void {
  if (!mayReceive(participant, publication)) {
    setRemotePublicationSubscribed(publication, false);
    return;
  }
  const peer = createLiveKitParticipant(participant);
  if (!peer) return;
  updateLiveKitPublicationState(peer, publication);

  const mediaTrack = track.mediaStreamTrack;
  if (
    peer.screenAuthoritative === false &&
    (isScreenVideoPublication(publication) || isScreenAudioPublication(publication))
  ) {
    clearScreenSubscriptionRetry(publication);
    publication.setSubscribed(false);
    detachRemoteScreen(peer);
    return;
  }

  if (isCameraPublication(publication)) {
    if (getInstalledCallPorts()?.mediaPolicy.camera === false) {
      setRemotePublicationSubscribed(publication, false);
      peer.cameraStream = null;
      return;
    }
    peer.camera = true;
    if (mediaTrack.readyState === 'ended') peer.cameraStream = null;
    else if (peer.cameraStream?.getVideoTracks()[0] !== mediaTrack) {
      peer.cameraStream = markRaw(new MediaStream([mediaTrack]));
    }
    applyRemoteVideoVisibility(peer, publication);
    void applyRemoteCameraDemand(peer, publication);
    return;
  }

  const stream = track.mediaStream || new MediaStream([mediaTrack]);
  if (isScreenVideoPublication(publication)) {
    screenRecoveryGrace.cancel(peer.id);
    applyRemoteVideoVisibility(peer, publication);
    void applyRemoteScreenVideoDemand(peer, publication);
    if (mediaTrack.readyState !== 'ended') attachRemoteScreenStream(peer, screenPublicationStream(peer, track));
    if (mediaTrack.readyState !== 'ended') clearScreenSubscriptionRetry(publication);
    else void scheduleScreenSubscriptionRetry(peer, publication);
    return;
  }

  if (isScreenAudioPublication(publication)) {
    screenRecoveryGrace.cancel(peer.id);
    if (mediaTrack.readyState !== 'ended') attachRemoteScreenStream(peer, screenPublicationStream(peer, track));
    if (mediaTrack.readyState !== 'ended') clearScreenSubscriptionRetry(publication);
    else void scheduleScreenSubscriptionRetry(peer, publication);
    return;
  }

  if (isMicrophonePublication(publication)) {
    if (nativeReceiveRoute.active) return;
    peer.voiceIssue = '';
    attachRemoteTrack(peer, mediaTrack, stream, track.receiver);
    updatePeerStatus(peer);
  }
}

export function handleLiveKitTrackUnsubscribed(
  track: RemoteTrack,
  publication: RemoteTrackPublication,
  participant: RemoteParticipant
): void {
  const peer = currentMediaPeer(participant);
  if (!peer || !mayReceive(participant, publication)) return;

  if (isCameraPublication(publication)) {
    if (peer.cameraStream?.getVideoTracks()[0] === track.mediaStreamTrack) peer.cameraStream = null;
    return;
  }

  if (isScreenVideoPublication(publication)) {
    detachRemoteScreenVideoTrack(peer, track.mediaStreamTrack.id);
    if (shouldSubscribeToScreen(peer)) void scheduleScreenSubscriptionRetry(peer, publication);
    return;
  }

  if (isScreenAudioPublication(publication)) {
    detachRemoteScreenAudioTrack(peer, track.mediaStreamTrack.id);
    if (shouldSubscribeToScreen(peer)) void scheduleScreenSubscriptionRetry(peer, publication);
    return;
  }

  if (isMicrophonePublication(publication)) {
    detachRemoteAudioTrack(peer, track.mediaStreamTrack.id);
    peer.micReceiver = null;
    if (!state.outputMuted) peer.voiceIssue = '';
    updatePeerStatus(peer);
  }
}

export function handleLiveKitTrackUnpublished(
  publication: RemoteTrackPublication,
  participant: RemoteParticipant
): void {
  clearScreenSubscriptionRetry(publication);
  const peer = currentMediaPeer(participant);
  if (!peer || !mayReceive(participant, publication)) return;

  if (isCameraPublication(publication)) {
    peer.camera = false;
    peer.cameraStream = null;
    return;
  }

  const remainingPublications = participant.trackPublications
    ? [...participant.trackPublications.values()].filter(
        (candidate) => candidate.trackSid !== publication.trackSid && mayReceive(participant, candidate)
      )
    : [];
  const screenPresence = getScreenPublicationPresence(
    remainingPublications,
    isScreenVideoPublication,
    isScreenAudioPublication
  );

  if (isScreenAudioPublication(publication)) {
    if (!screenPresence.active) {
      const audioTrackId = publication.track?.mediaStreamTrack?.id;
      if (audioTrackId) detachRemoteScreenAudioTrack(peer, audioTrackId);
      scheduleRemoteScreenLoss(peer.id);
      return;
    }
    const hadScreen = peer.screen;
    peer.screen = peer.screenAuthoritative === false ? false : screenPresence.active;
    peer.screenAudio = screenPresence.hasAudio;
    const audioTrackId = publication.track?.mediaStreamTrack?.id;
    if (audioTrackId) detachRemoteScreenAudioTrack(peer, audioTrackId);
    applyRemoteScreenCue(peer, hadScreen, peer.screen);
    if (!peer.screen) detachRemoteScreen(peer);
    refreshScreenTiles();
    refreshScreenStage();
    return;
  }

  if (isScreenVideoPublication(publication)) {
    if (!screenPresence.active) {
      const videoTrackId = publication.track?.mediaStreamTrack?.id;
      if (videoTrackId) detachRemoteScreenVideoTrack(peer, videoTrackId);
      scheduleRemoteScreenLoss(peer.id);
      return;
    }
    const hadScreen = peer.screen;
    peer.screen = peer.screenAuthoritative === false ? false : screenPresence.active;
    peer.screenAudio = screenPresence.hasAudio;

    applyRemoteScreenCue(peer, hadScreen, peer.screen);
    const videoTrackId = publication.track?.mediaStreamTrack?.id;
    if (videoTrackId) detachRemoteScreenVideoTrack(peer, videoTrackId);
    if (!screenPresence.hasVideo) detachRemoteScreenVideoTracks(peer);
    refreshScreenTiles();
    refreshScreenStage();
    return;
  }

  if (isMicrophonePublication(publication)) {
    peer.micReceiver = null;
    peer.voiceIssue = '';
    updatePeerStatus(peer);
  }
}

function scheduleRemoteScreenLoss(peerId: string): void {
  screenRecoveryGrace.schedule(peerId, () => finalizeRemoteScreenLoss(peerId));
}

function finalizeRemoteScreenLoss(peerId: string): void {
  const peer = state.peers.get(peerId);
  if (!peer) return;
  const participant = videoParticipant(peer);
  const publications = participant
    ? [...participant.trackPublications.values()].filter((p) => mayReceive(participant, p))
    : [];
  const presence = getScreenPublicationPresence(publications, isScreenVideoPublication, isScreenAudioPublication);
  if (presence.active) {
    screenRecoveryGrace.cancel(peerId);
    return;
  }
  const hadScreen = peer.screen;
  peer.screen = false;
  peer.screenAudio = false;
  detachRemoteScreen(peer);
  applyRemoteScreenCue(peer, hadScreen, false);
  refreshScreenTiles();
  refreshScreenStage();
}

export function syncAuthoritativeScreenPresence(peerId: string, screen: boolean): void {
  const peer = state.peers.get(peerId);
  if (peer) {
    peer.screenAuthoritative = screen;
    if (!screen) {
      peer.screen = false;
      peer.screenAudio = false;
      detachRemoteScreen(peer);
    }
  }
  if (screen) {
    screenRecoveryGrace.cancel(peerId);
    return;
  }
  screenRecoveryGrace.authoritativeStop(peerId);
}
