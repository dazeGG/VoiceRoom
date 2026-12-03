import { privateMediaSources } from '../services/native-private-call';
import { hasNativeOwner, syncNativeOwner } from '../services/native-voice-owner';
import { t } from '@voiceroom/ui-kit/i18n';
import { useRoomDeviceUiStore } from '../core/room-device-ui.store';
import { state } from '../core/room-runtime.store';
import { postState } from '../room/presence';
import { supportsAudioOutputSelection, syncPlaybackMuteState, unlockAudio } from '../services/media-playback-service';
import { playMicCue, playOutputCue } from '../media/cues';
import {
  getLocalMicrophoneCapture,
  setMicrophoneCaptureEnabled,
  syncMicrophoneProcessing,
  syncPushToTalkGate
} from '../services/microphone-service';
import { syncLiveKitVoiceSubscriptions, syncLocalMicrophonePublicationMuted } from '../services/livekit-service';
import { getDisplayName } from './names';
import { clearAllSpeaking, updateParticipant } from '../room/participants';
import { refreshAllSpeaking } from '../media/meters';
import { persistMicrophoneMode, persistOutputMuted } from '../core/settings';
import { showToast } from './toast';
import { useVoiceSessionStore } from '../core/voice-session.store';
import { PUSH_TO_TALK_RELEASE_HOLD_MS, type MicrophoneMode } from '../core/config';
import { hasMicrophoneCaptureIntent, isMicrophoneShownMuted } from '../core/microphone-mute';

import { createLogger, errorContext } from '../diagnostics';

const log = createLogger('room:controls');

let pushToTalkReleaseTimer = 0;

/**
 * Mirror the current mic/output mute state to the lobby voice-session store.
 * Every mute, deafen and push-to-talk change passes here, so the capture's
 * processing follows it too (paused after a few seconds of a real mute), and
 * detector-driven rings re-apply the rules without waiting for the next sound.
 */
function syncVoiceSessionControls(): void {
  syncNativeOwner();
  useVoiceSessionStore().setVoiceControlsState({ muted: isMicrophoneShownMuted(), deafened: state.outputMuted });
  syncMicrophoneProcessing();
  refreshAllSpeaking();
}

export interface CallControlsView {
  label: string;
  ariaPressed: boolean;
  disabled: boolean;
  stateName: 'idle' | 'connecting' | 'muted' | 'live' | 'ptt' | 'ptt-active';
}

export interface OutputControlsView {
  label: string;
  ariaPressed: boolean;
  stateName: 'muted' | 'live';
}

export interface CameraControlsView {
  label: string;
  ariaPressed: boolean;
  disabled: boolean;
  stateName: 'off' | 'on';
}

export interface ScreenControlsView {
  label: string;
  ariaPressed: boolean;
  disabled: boolean;
  stateName: 'idle' | 'live';
}

export function getCallControlsView(): CallControlsView {
  const label = !state.joined
    ? state.connecting
      ? t('Подключение')
      : t('Подключить микрофон')
    : state.microphoneMissing
      ? t('Микрофона нет: подключить')
      : state.microphoneMode === 'push-to-talk'
        ? state.pushToTalkActive
          ? t('Push-to-talk: микрофон открыт')
          : t('Push-to-talk: микрофон закрыт')
        : state.muted
          ? t('Включить микрофон')
          : t('Выключить микрофон');

  return {
    label,
    ariaPressed: Boolean(state.joined && isMicrophoneShownMuted()),
    disabled: state.connecting,
    stateName: state.connecting
      ? 'connecting'
      : !state.joined
        ? 'idle'
        : state.microphoneMissing
          ? 'muted'
          : state.microphoneMode === 'push-to-talk'
            ? state.pushToTalkActive
              ? 'ptt-active'
              : 'ptt'
            : state.muted
              ? 'muted'
              : 'live'
  };
}

export function getOutputControlsView(): OutputControlsView {
  const label = state.outputMuted ? t('Включить звук') : t('Выключить звук');
  return {
    label,
    ariaPressed: state.outputMuted,
    stateName: state.outputMuted ? 'muted' : 'live'
  };
}

export function getCameraControlsView(): CameraControlsView {
  const on = Boolean(state.localCameraStream) || privateMediaSources.value.includes('camera');
  return {
    label: on ? t('Выключить камеру') : t('Включить камеру'),
    ariaPressed: on,
    disabled: !state.joined || state.connecting || state.cameraStarting,
    stateName: on ? 'on' : 'off'
  };
}

export function getScreenControlsView(): ScreenControlsView {
  const sharing = Boolean(state.localScreenStream) || privateMediaSources.value.includes('screen_share');
  return {
    label: sharing ? t('Закончить стрим') : t('Показать экран'),
    ariaPressed: sharing,
    disabled: !state.joined || state.connecting || state.screenStarting,
    stateName: sharing ? 'live' : 'idle'
  };
}

export function syncOutputDeviceUiState(): void {
  useRoomDeviceUiStore().outputDisabled = !supportsAudioOutputSelection();
}

function setMicrophoneMuted(muted: boolean, options: { playCue?: boolean; post?: boolean } = {}): void {
  const { playCue = true, post = true } = options;
  if (!state.localStream && !hasNativeOwner() && !state.microphoneDeferred) return;
  const nextMuted = Boolean(muted || state.self?.serverMuted);
  if (state.muted === nextMuted) return;

  if (nextMuted && state.pushToTalkActive) {
    state.pushToTalkActive = false;
    state.pushToTalkPressId = undefined;
    window.clearTimeout(pushToTalkReleaseTimer);
    pushToTalkReleaseTimer = 0;
    syncPushToTalkGate();
  }

  state.muted = nextMuted;
  syncDeferredBrowserMicrophone();
  syncNativeOwner();
  setMicrophoneCaptureEnabled(getLocalMicrophoneCapture(), !state.muted);
  syncLocalMicrophonePublicationMuted().catch((error: unknown) =>
    log.warn('liveKit microphone mute failed', errorContext(error))
  );

  if (playCue) playMicCue(state.muted);
  updateParticipant({
    deafened: state.outputMuted,
    id: state.peerId,
    muted: isMicrophoneShownMuted(),
    name: getDisplayName()
  });
  syncVoiceSessionControls();
  if (post) postState().catch(() => {});
}

/**
 * Push the shown mute state out when it changed without `state.muted` changing,
 * e.g. switching a muted open microphone to push-to-talk, where
 * `setMicrophoneMuted` has nothing to do but the room must stop showing a mute.
 */
function syncShownMicrophoneMute(): void {
  syncLocalMicrophonePublicationMuted().catch((error: unknown) =>
    log.warn('liveKit microphone mute failed', errorContext(error))
  );
  updateParticipant({
    deafened: state.outputMuted,
    id: state.peerId,
    muted: isMicrophoneShownMuted(),
    name: getDisplayName()
  });
  syncVoiceSessionControls();
  postState().catch(() => {});
}

/**
 * After the call gained or lost its microphone: unmute a microphone the user
 * just asked for, and show everyone the current state either way.
 */
export function syncMicrophoneControls(options: { unmute?: boolean } = {}): void {
  if (options.unmute && state.localStream && state.microphoneMode === 'open' && !state.outputMuted) {
    setMicrophoneMuted(false, { playCue: false });
    return;
  }
  syncShownMicrophoneMute();
}

export function syncDeferredBrowserMicrophone(): void {
  const room = state.livekitRoom;
  if (!room || !state.joined || !state.microphoneDeferred || !hasMicrophoneCaptureIntent() || hasNativeOwner()) return;
  void import('./devices')
    .then(async (devices) => {
      if (state.livekitRoom !== room || !state.microphoneDeferred || !hasMicrophoneCaptureIntent()) return;
      const outcome = await devices.attachMicrophoneOutcome({ onDemand: true });
      if (state.livekitRoom !== room || !state.joined) return;
      if (outcome === 'applied') syncMicrophoneControls();
      else if (
        ['busy', 'failed', 'timed_out'].includes(outcome) &&
        state.microphoneDeferred &&
        hasMicrophoneCaptureIntent()
      ) {
        setMicrophoneMuted(true, { playCue: false });
      }
    })
    .catch((error: unknown) => log.warn('deferred microphone failed', errorContext(error)));
}

function toggleMute(): void {
  if (state.self?.serverMuted) return;
  if (!state.localStream && !hasNativeOwner() && !state.microphoneDeferred) {
    // Joined without a microphone: the button tries to add one.
    void import('./devices')
      .then((devices) => devices.attachMicrophone())
      .then((attached) => {
        if (attached) syncMicrophoneControls({ unmute: true });
      })
      .catch((error: unknown) => log.warn('microphone attach failed', errorContext(error)));
    return;
  }
  if (state.microphoneMode === 'push-to-talk' && !state.outputMuted) {
    showToast(t('В режиме Push-to-talk удерживайте назначенную клавишу'));
    return;
  }

  // Deafened force-mutes the microphone, so the mic button has nothing to
  // unmute on its own. Rather than refuse, take it as the intent to come back
  // to the conversation and lift the output mute too — the same thing the
  // headphone button would do, which is what people expect from Discord.
  if (state.outputMuted) {
    toggleOutputMute({ unmuteMicrophone: true });
    return;
  }

  setMicrophoneMuted(!state.muted);
}

export function setMicrophoneMode(mode: MicrophoneMode): MicrophoneMode {
  const nextMode = persistMicrophoneMode(mode);
  state.microphoneMode = nextMode;
  resetPushToTalkState();
  if (state.outputMuted) state.micMutedBeforeOutputMute = nextMode === 'push-to-talk';

  if (state.localStream || hasNativeOwner()) {
    const shouldMute = nextMode === 'push-to-talk' || state.outputMuted;
    const wasMuted = state.muted;
    setMicrophoneMuted(shouldMute, { playCue: false });
    if (state.muted === wasMuted) syncShownMicrophoneMute();
  }
  return nextMode;
}

export function beginPushToTalk(pressId?: number): boolean {
  if (
    state.microphoneMode !== 'push-to-talk' ||
    state.self?.serverMuted ||
    !state.joined ||
    (!state.localStream && !hasNativeOwner() && !state.microphoneDeferred) ||
    state.outputMuted
  )
    return false;

  if (state.pushToTalkActive && !pushToTalkReleaseTimer && state.pushToTalkPressId !== pressId) return false;
  window.clearTimeout(pushToTalkReleaseTimer);
  pushToTalkReleaseTimer = 0;
  if (state.pushToTalkActive && state.pushToTalkPressId === pressId) return true;

  state.pushToTalkPressId = pressId;
  state.pushToTalkActive = true;
  syncPushToTalkGate();
  const wasMuted = state.muted;
  setMicrophoneMuted(false, { playCue: false });
  if (!wasMuted) syncNativeOwner();
  // The ring lights with the key even when the mute state did not change.
  refreshAllSpeaking();
  return true;
}

export function endPushToTalk(options: { immediate?: boolean | undefined; pressId?: number | undefined } = {}): void {
  if (!state.pushToTalkActive || state.pushToTalkPressId !== options.pressId) return;
  window.clearTimeout(pushToTalkReleaseTimer);

  const close = () => {
    pushToTalkReleaseTimer = 0;
    state.pushToTalkActive = false;
    state.pushToTalkPressId = undefined;
    syncPushToTalkGate();
    setMicrophoneMuted(true, { playCue: false });
  };

  if (options.immediate) {
    close();
    return;
  }

  pushToTalkReleaseTimer = window.setTimeout(close, PUSH_TO_TALK_RELEASE_HOLD_MS);
}

export function resetPushToTalkState(): void {
  window.clearTimeout(pushToTalkReleaseTimer);
  pushToTalkReleaseTimer = 0;
  state.pushToTalkActive = false;
  state.pushToTalkPressId = undefined;
  syncNativeOwner();
  syncPushToTalkGate();
  refreshAllSpeaking();
}

export async function handleMicButtonClick(event: Event): Promise<void> {
  if (!state.joined) {
    const { joinRoom } = await import('../room/room');
    await joinRoom(event);
    return;
  }

  toggleMute();
}

// The local latch persists until the user unmutes, including while media ownership changes.
export function applyServerMicrophoneMute(): void {
  state.micMutedBeforeOutputMute = true;
  setMicrophoneMuted(true, { playCue: false, post: false });
  state.muted = true;
  if (state.pushToTalkActive) resetPushToTalkState();
  setMicrophoneCaptureEnabled(getLocalMicrophoneCapture(), false);
}

/** Toggle the microphone from outside the room UI (e.g. the lobby voice widget). */
export function toggleMicrophoneMuted(): void {
  if (!state.joined) return;
  toggleMute();
}

/**
 * @param options.unmuteMicrophone Undeafening from the microphone button also
 * opens the microphone, regardless of whether it happened to be muted before
 * the output was cut.
 */
export function toggleOutputMute(options: { unmuteMicrophone?: boolean } = {}): void {
  const nextOutputMuted = !state.outputMuted;
  if (nextOutputMuted) {
    state.micMutedBeforeOutputMute = state.muted;
  }

  playOutputCue(nextOutputMuted);
  state.outputMuted = nextOutputMuted;
  persistOutputMuted(state.outputMuted);

  if (state.localStream || hasNativeOwner() || state.microphoneDeferred) {
    if (state.outputMuted) {
      setMicrophoneMuted(true, { playCue: false, post: false });
    } else if (state.microphoneMode === 'open' && (options.unmuteMicrophone || !state.micMutedBeforeOutputMute)) {
      setMicrophoneMuted(false, { playCue: false, post: false });
    }
  }

  // Deafen changes whether an idle push-to-talk microphone shows as muted even
  // when `state.muted` stays put, so the SFU publication is resynced either way.
  syncLocalMicrophonePublicationMuted().catch((error: unknown) =>
    log.warn('liveKit microphone mute failed', errorContext(error))
  );

  // Rings are cleared on the same tick as the mute so none survives the switch.
  if (state.outputMuted) clearAllSpeaking();

  syncOutputDeviceUiState();
  syncLiveKitVoiceSubscriptions();
  syncPlaybackMuteState({ muteDelayMs: nextOutputMuted ? 220 : 0 });
  updateParticipant({
    deafened: state.outputMuted,
    id: state.peerId,
    muted: isMicrophoneShownMuted(),
    name: getDisplayName()
  });
  syncVoiceSessionControls();
  postState().catch(() => {});
  if (!state.outputMuted) unlockAudio().catch(() => {});
}
