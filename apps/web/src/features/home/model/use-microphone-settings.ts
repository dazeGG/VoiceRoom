import { computed, onMounted, ref, watch } from 'vue';
import {
  GATE_ON_DEFAULT_DB,
  restoreOutputDevice,
  selectMicrophone,
  setMicrophoneVolume,
  setOutputDevice,
  updateGateThresholdFromSlider,
  useRoomDeviceUiStore
} from '@voiceroom/call/engine';
import { withSavedDeviceMissing } from '@/shared/audio/device-list';
import { t } from '@/shared/i18n';
import {
  enumerateMicrophones,
  enumerateSpeakers,
  gateMeterPosition,
  gateValueLabel,
  isGateDisabled,
  persistSpeaker,
  readSoundSettings,
  startMicMeter,
  GATE_THRESHOLD_MIN_DB,
  type DeviceOption,
  type MicMeter
} from './sound-settings';
import type { ToastOptions } from './toasts.store';

export function useMicrophoneSettings(toast: (message: string, options?: ToastOptions) => void) {
  const saved = readSoundSettings();
  const savedGateOn = !isGateDisabled(saved.gateThresholdDb);

  const microphones = ref<DeviceOption[]>([]);
  const speakers = ref<DeviceOption[]>([]);
  const micId = ref(saved.microphoneDeviceId);
  const speakerId = ref(saved.outputDeviceId);
  const devices = useRoomDeviceUiStore();
  const gateOn = ref(savedGateOn);
  const gateDb = ref(savedGateOn ? saved.gateThresholdDb : GATE_ON_DEFAULT_DB);
  const micLevelDb = ref(GATE_THRESHOLD_MIN_DB);
  const micVolume = ref(saved.microphoneVolume);

  let confirmedSpeakerId = saved.outputDeviceId;
  let speakerChangeGeneration = 0;
  let activeMicMeter: MicMeter | null = null;
  let latestMicVolume = saved.microphoneVolume;

  const gateOpen = computed(() => !gateOn.value || micLevelDb.value >= gateDb.value);
  // Only surface the live level while the gate is on — off means "don't capture
  // or show the mic level" (the meter watcher below stops capturing too).
  const levelScale = computed(() => (gateOn.value ? gateMeterPosition(micLevelDb.value).toFixed(3) : '0'));
  const gateLabel = computed(() => (gateOn.value ? gateValueLabel(gateDb.value) : t('Выкл')));
  const microphoneOptions = computed(() => [
    { value: '', label: t('Системный') },
    ...microphones.value.map((mic) => ({ value: mic.deviceId, label: mic.label }))
  ]);
  const speakerOptions = computed(() =>
    withSavedDeviceMissing(
      [
        { value: '', label: t('Системный') },
        ...speakers.value.map((speaker) => ({ value: speaker.deviceId, label: speaker.label }))
      ],
      speakerId.value
    )
  );

  onMounted(() => {
    void enumerateMicrophones().then((list) => (microphones.value = list));
    void enumerateSpeakers().then((list) => (speakers.value = list));
  });

  // Live mic meter while the gate is on, so the mic is captured solely to show
  // the level for tuning the threshold. It is released the moment the gate goes
  // off or the tab closes.
  watch(
    [gateOn, micId],
    ([on, id], _before, onCleanup) => {
      if (!on) return;
      latestMicVolume = micVolume.value;
      const intent = new AbortController();
      let meter: MicMeter | null = null;

      void startMicMeter(
        id,
        latestMicVolume,
        (db) => {
          if (!intent.signal.aborted) micLevelDb.value = db;
        },
        intent.signal
      ).then((started) => {
        if (intent.signal.aborted) {
          started?.stop();
          return;
        }
        meter = started;
        activeMicMeter = started;
        if (started) {
          started.setVolume(latestMicVolume);
          // Permission granted: device labels are now readable, so refresh the lists.
          void enumerateMicrophones().then((list) => {
            if (!intent.signal.aborted) microphones.value = list;
          });
          void enumerateSpeakers().then((list) => {
            if (!intent.signal.aborted) speakers.value = list;
          });
        }
      });

      onCleanup(() => {
        intent.abort();
        if (activeMicMeter === meter) activeMicMeter = null;
        meter?.stop();
        micLevelDb.value = GATE_THRESHOLD_MIN_DB;
      });
    },
    { immediate: true }
  );

  async function onMicChange(value: string): Promise<void> {
    micId.value = value;
    micId.value = await selectMicrophone(value);
  }

  async function onSpeakerChange(value: string): Promise<void> {
    const generation = ++speakerChangeGeneration;
    speakerId.value = value;
    persistSpeaker(speakerId.value);
    const synced = await setOutputDevice(speakerId.value);
    if (generation !== speakerChangeGeneration) return;
    if (synced) {
      confirmedSpeakerId = speakerId.value;
      return;
    }

    speakerId.value = confirmedSpeakerId;
    persistSpeaker(confirmedSpeakerId);
    await restoreOutputDevice(confirmedSpeakerId);
    toast(t('Не удалось переключить динамик'));
  }

  function persistGate(): void {
    updateGateThresholdFromSlider(gateOn.value ? gateDb.value : GATE_THRESHOLD_MIN_DB);
  }

  function toggleGate(): void {
    gateOn.value = !gateOn.value;
    persistGate();
  }

  function onGateChange(value: number): void {
    gateDb.value = Math.round(value);
    if (gateOn.value) persistGate();
  }

  function onMicrophoneVolumeChange(value: number): void {
    micVolume.value = setMicrophoneVolume(value);
    latestMicVolume = micVolume.value;
    activeMicMeter?.setVolume(latestMicVolume);
  }
  return {
    micId,
    speakerId,
    microphones,
    speakers,
    devices,
    gateOn,
    gateDb,
    micVolume,
    gateOpen,
    levelScale,
    gateLabel,
    microphoneOptions,
    speakerOptions,
    onMicChange,
    onSpeakerChange,
    toggleGate,
    onGateChange,
    onMicrophoneVolumeChange
  };
}
