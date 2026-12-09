// What code outside the room feature may use of the room client: the sounds,
// hotkeys and sound settings the lobby shares with a call, and the few actions
// the lobby's settings take on a running call. Everything else stays inside.

export {
  playDirectMessageCue,
  playFriendAcceptedCue,
  playFriendRequestCue,
  playMicCue,
  playPeerCue,
  playRingCue,
  playRoomChatMessageCue,
  playStreamCue,
  startCallRinger,
  startCallRingback,
  waitForCallRingerAudio
} from './media/cues';
export { setCueSet, type CueSet } from './media/cue-files';
export { getDefaultHotkeyBinding, readHotkeyBinding, writeHotkeyBinding, type HotkeyAction } from './core/hotkeys';
export { desktopGlobalHotkeysAvailable, setDesktopGlobalHotkeysSuspended } from './services/desktop-hotkey-service';
export {
  DEFAULT_GATE_THRESHOLD_DB,
  DEFAULT_MASTER_VOLUME,
  DEFAULT_MICROPHONE_MODE,
  DEFAULT_MICROPHONE_VOLUME,
  DEFAULT_NOISE_MODE,
  DEFAULT_NOTIFICATION_VOLUME,
  GATE_ON_DEFAULT_DB,
  GATE_THRESHOLD_DB_STORAGE_KEY,
  GATE_THRESHOLD_MAX_DB,
  GATE_THRESHOLD_MIN_DB,
  MICROPHONE_DEVICE_STORAGE_KEY,
  NOISE_MODES,
  NOISE_MODE_STORAGE_KEY,
  OUTPUT_DEVICE_STORAGE_KEY,
  type MicrophoneMode,
  type NoiseMode,
  type NoiseModePreference
} from './core/config';
export {
  amplitudeToDb,
  clampGateThresholdDb,
  getDbMeterPosition,
  getNoiseMode,
  getNotificationVolumeMultiplier,
  getStoredGateThresholdDb,
  getStoredMasterVolume,
  getStoredMicrophoneMode,
  getStoredMicrophoneVolume,
  getStoredNoiseMode,
  getStoredNotificationVolume,
  isNoiseMode,
  persistMasterVolume,
  persistNotificationVolume,
  resolveNoiseMode
} from './core/settings';
export { acquireBrowserInput } from './core/native-capture-cutoff';
export { applyNativeInputSettings, requireBrowserMedia } from './services/native-voice-owner';
export { clientRoomName, isLocalSpeaking, onCallCaptureScopeChange } from './core/room-runtime.store';
export { restoreOutputDevice, setOutputDevice, syncAudioBusSettings } from './services/audio-bus';
export { syncNativeVoiceReceive } from './services/native-voice-receive';
export { setMicrophoneVolume } from './services/microphone-service';
export { setMicrophoneMode } from './ui/controls';
export { switchNoiseMode } from './ui/devices';
export { NOISE_MODE_SELECT_OPTIONS, useRoomDeviceUiStore } from './core/room-device-ui.store';
export { syncLocalHat, syncLocalProfile } from './room/participants';
export { getDisplayName, getRememberedGuestName } from './ui/names';
export { publishGuestAvatar, rememberGuestName } from './room/presence';
export { useVoiceSessionStore } from './core/voice-session.store';
export { useScreenUiStore } from './core/screen-ui.store';
export { useParticipantsUiStore } from './core/participants-ui.store';
