import { onBeforeUnmount, ref } from 'vue';
import {
  playDirectMessageCue,
  playFriendAcceptedCue,
  playMicCue,
  playPeerCue,
  playRoomChatMessageCue,
  playStreamCue,
  syncAudioBusSettings
} from '@voiceroom/call/engine';
import { persistMasterVolume, persistNotificationVolume, readSoundSettings } from './sound-settings';
import { readRoomSwitchConfirmEnabled, writeRoomSwitchConfirmEnabled } from './room-switch-confirmation';

export function useSoundSettings() {
  const PREVIEW_CUE_GAP_MS = 620;

  const saved = readSoundSettings();

  const masterVolume = ref(saved.masterVolume);
  const notificationVolume = ref(saved.notificationVolume);
  const confirmRoomSwitch = ref(readRoomSwitchConfirmEnabled());

  const previewingSounds = ref(false);
  let soundPreviewTimers: number[] = [];

  function stopSoundPreview(): void {
    for (const timer of soundPreviewTimers) window.clearTimeout(timer);
    soundPreviewTimers = [];
    previewingSounds.value = false;
  }

  onBeforeUnmount(stopSoundPreview);

  function onNotificationVolumeChange(value: number): void {
    notificationVolume.value = persistNotificationVolume(value);
    syncAudioBusSettings();
  }

  function onMasterVolumeChange(value: number): void {
    masterVolume.value = persistMasterVolume(value);
    syncAudioBusSettings();
  }

  function toggleRoomSwitchConfirm(): void {
    confirmRoomSwitch.value = !confirmRoomSwitch.value;
    writeRoomSwitchConfirmEnabled(confirmRoomSwitch.value);
  }

  function previewNotificationSound(): void {
    if (previewingSounds.value) return;
    stopSoundPreview();
    previewingSounds.value = true;
    const cues = [
      () => playPeerCue('join'),
      () => playMicCue(true),
      () => playStreamCue('start'),
      () => playRoomChatMessageCue(),
      () => playDirectMessageCue(),
      () => playFriendAcceptedCue()
    ];
    cues.forEach((play, index) => {
      soundPreviewTimers.push(window.setTimeout(play, index * PREVIEW_CUE_GAP_MS));
    });
    soundPreviewTimers.push(window.setTimeout(stopSoundPreview, cues.length * PREVIEW_CUE_GAP_MS));
  }
  return {
    masterVolume,
    notificationVolume,
    confirmRoomSwitch,
    previewingSounds,
    onMasterVolumeChange,
    onNotificationVolumeChange,
    toggleRoomSwitchConfirm,
    previewNotificationSound
  };
}
