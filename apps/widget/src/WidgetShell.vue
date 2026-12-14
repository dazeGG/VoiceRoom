<script setup lang="ts">
import { Button, Callout, Field, IconButton, Select, Slider } from '@voiceroom/ui-kit/components';
import { onMounted, onBeforeUnmount, ref, computed, reactive, useTemplateRef, watch } from 'vue';
import { X } from '@lucide/vue';
import { WIDGET_SERVICE_URL, parseWidgetMessage, type WidgetBootstrap } from '@voiceroom/shared/contracts/widget';
import { WidgetCallLayout, WidgetJoinControls } from '@voiceroom/ui/widget';
import { state } from '@voiceroom/call/engine/core/room-runtime.store';
import { isMicrophoneShownMuted } from '@voiceroom/call/engine/core/microphone-mute';
import { NOISE_MODE_SELECT_OPTIONS, useRoomDeviceUiStore } from '@voiceroom/call/engine/core/room-device-ui.store';
import { useScreenUiStore } from '@voiceroom/call/engine/core/screen-ui.store';
import { useToastUiStore } from '@voiceroom/call/engine/core/toast-ui.store';
import {
  getParticipantAudioPreference,
  getParticipantAudioPreferenceKey,
  storeParticipantAudioPreference
} from '@voiceroom/call/engine/core/settings';
import { switchCamera, toggleCamera } from '@voiceroom/call/engine/services/camera-service';
import {
  applyRemoteParticipantAudioPreferences,
  setLocalAppAudioSuppressed,
  unlockAudio
} from '@voiceroom/call/engine/services/media-playback-service';
import { handleScreenButtonClick } from '@voiceroom/call/engine/services/screen-share-service';
import { getScreenControlsView, toggleMicrophoneMuted } from '@voiceroom/call/engine/ui/controls';
import {
  refreshDevices,
  switchMicrophone,
  switchNoiseMode,
  switchOutputDevice
} from '@voiceroom/call/engine/ui/devices';
import { enterScreenView, leaveScreenView } from '@voiceroom/call/engine/ui/screen-view';
import { canCaptureScreen } from './screen-capture';
import { useWidgetSession } from './session';
import WidgetScreen from './WidgetScreen.vue';

const props = defineProps<{ bootstrap: WidgetBootstrap }>();
const session = useWidgetSession();
const { entry } = session;
const site = props.bootstrap.entry;
if (site?.name) entry.name = site.name;
const devices = useRoomDeviceUiStore();
const toast = useToastUiStore();
const screenUi = useScreenUiStore();
const screenCapture = canCaptureScreen();
const notice = computed(() => toast.items.at(-1));
const shell = useTemplateRef<HTMLElement>('shell');
const code = ref('');
const expandable = ref(false);
const expanded = ref(false);
type Device = 'input' | 'output' | 'camera';
const panel = ref<Device | 'participant' | null>(null);
const outputSuppressed = ref(false);
watch(
  () => state.localAppAudioSuppressed,
  (suppressed) => {
    if (!suppressed && outputSuppressed.value) setLocalAppAudioSuppressed(true);
  },
  { flush: 'sync' }
);
const panelLabels = {
  input: 'Настройки микрофона',
  output: 'Настройки динамика',
  camera: 'Настройки камеры'
};
const participantId = ref('');
const participantVolume = ref(1);
const participants = computed(() =>
  [...(state.self ? [state.self] : []), ...state.peers.values()].map((peer) => ({
    id: peer.id,
    name: peer.name || 'Гость',
    self: peer.isLocal,
    muted: peer.isLocal ? isMicrophoneShownMuted() || peer.serverMuted : peer.muted || peer.serverMuted,
    speaking: peer.speaking,
    hat: peer.hat ?? null,
    screen: entry.screenAllowed && !peer.isLocal && peer.screen && state.viewedScreenPeerId !== peer.id,
    cameraStream: entry.cameraAllowed && peer.camera ? peer.cameraStream : null
  }))
);
const selectedParticipant = computed(() => participants.value.find(({ id }) => id === participantId.value));
const screenControls = computed(getScreenControlsView);
// The share each person was showing when its screen was closed here. It does not open by itself again.
const dismissedScreens = reactive(new Map<string, string>());
function isDismissed({ id, screenStreamId }: { id: string; screenStreamId?: string }): boolean {
  // While the connection comes back the share may have no id yet.
  return dismissedScreens.has(id) && (!screenStreamId || dismissedScreens.get(id) === screenStreamId);
}
async function watchScreen(id: string) {
  dismissedScreens.delete(id);
  await enterScreenView(id);
}
async function closeScreen() {
  const peer = state.peers.get(state.viewedScreenPeerId);
  if (peer) dismissedScreens.set(peer.id, peer.screenStreamId);
  await leaveScreenView({ keepPreview: false });
}
const sharedScreens = computed(() =>
  entry.joined && entry.screenAllowed
    ? [...state.peers.values()].filter((p) => !p.isLocal && p.screen && !isDismissed(p)).map((p) => p.id)
    : []
);
// The engine plays the sound of a screen that lost its picture, so its controls stay reachable.
const screenSoundOnly = computed(
  () =>
    screenUi.revision >= 0 &&
    !screenUi.activeStream &&
    Boolean(
      state.peers
        .get(state.viewedScreenPeerId)
        ?.screenStream?.getAudioTracks()
        .some((track) => track.readyState !== 'ended')
    )
);
// A sharer who lost the connection keeps the seat for a while: without picture and sound the tiles come back.
const screenViewing = computed(
  () => screenUi.stageVisible && (Boolean(screenUi.activeStream) || screenSoundOnly.value)
);
// The frame is small and has no list of streams, so a new screen opens by itself.
watch(
  sharedScreens,
  (current, previous = []) => {
    const started = current.find((id) => !previous.includes(id));
    if (started && !screenViewing.value) void run(() => enterScreenView(started));
  },
  { immediate: true }
);
const visiblePanel = computed(() => {
  if (panel.value === 'participant' && !selectedParticipant.value) return null;
  if (panel.value === 'camera' && !entry.cameraAllowed) return null;
  return panel.value;
});
const panelTitle = computed(() => {
  const current = visiblePanel.value;
  if (current === 'participant') return selectedParticipant.value?.name;
  return current ? panelLabels[current] : '';
});
const outputBlocked = computed(() => state.voiceConnection === 'playback-blocked' || state.audioUnlockPending);
const style = computed(() => ({
  '--vr-bg': props.bootstrap.config.background,
  '--vr-text': props.bootstrap.config.text,
  '--vr-accent': props.bootstrap.config.accent,
  '--widget-radius': `${props.bootstrap.config.radius}px`,
  borderRadius: `${props.bootstrap.config.radius}px`
}));
const notify = (type: 'requestCollapse' | 'requestExpand', active?: boolean) =>
  window.parent.postMessage(
    { version: 1, nonce: props.bootstrap.nonce, type, ...(active === undefined ? {} : { active }) },
    props.bootstrap.parentOrigin
  );
function receiveExpansion(event: MessageEvent<unknown>) {
  if (event.source !== window.parent || event.origin !== props.bootstrap.parentOrigin) return;
  const message = parseWidgetMessage(event.data);
  if (message?.type !== 'expandState' || message.nonce !== props.bootstrap.nonce || typeof message.active !== 'boolean')
    return;
  expandable.value = true;
  expanded.value = message.active;
}
onMounted(() => {
  window.addEventListener('message', receiveExpansion);
  if (site?.autoJoin) void join();
});
onBeforeUnmount(() => {
  window.removeEventListener('message', receiveExpansion);
  session.dispose();
});
async function run(action: () => Promise<unknown>) {
  try {
    await action();
  } catch (error) {
    session.report(error);
  }
}
function updateVolume(value: number) {
  const peer = state.peers.get(participantId.value);
  if (!peer) return;
  const preference = storeParticipantAudioPreference(getParticipantAudioPreferenceKey(peer.accountUserId, peer.id), {
    volume: Math.min(1, Math.max(0, value))
  });
  participantVolume.value = preference.volume;
  applyRemoteParticipantAudioPreferences(peer);
}
function togglePanel(next: Device) {
  panel.value = panel.value === next ? null : next;
  if (panel.value) void run(refreshDevices);
}
async function toggleOutput() {
  if (state.localAppAudioSuppressed || !outputBlocked.value) {
    outputSuppressed.value = !state.localAppAudioSuppressed;
    setLocalAppAudioSuppressed(outputSuppressed.value);
  }
  if (!state.localAppAudioSuppressed) await unlockAudio();
}
function toggleDevice(device: Device) {
  if (device === 'input') toggleMicrophoneMuted();
  else if (device === 'output') void run(toggleOutput);
  else if (entry.cameraAllowed) void run(toggleCamera);
}
function showParticipant(id: string) {
  panel.value = panel.value === 'participant' && participantId.value === id ? null : 'participant';
  participantId.value = id;
  const peer = state.peers.get(id);
  if (peer) {
    participantVolume.value = Math.min(
      1,
      getParticipantAudioPreference(getParticipantAudioPreferenceKey(peer.accountUserId, id)).volume
    );
  }
}
function enter(action: () => Promise<void>) {
  panel.value = null;
  return run(action);
}
function join() {
  return enter(() => (site ? session.meet(site.roomKey) : session.join(code.value)));
}
function leave() {
  panel.value = null;
  dismissedScreens.clear();
  session.leave();
}
</script>
<template>
  <main ref="shell" class="widget-shell" :class="{ 'widget-shell--call': entry.joined }" :style="style">
    <header v-if="bootstrap.config.mode === 'floating' && !entry.joined" class="widget-shell__header">
      <Button size="sm" variant="outline" @click="notify('requestCollapse')">Свернуть</Button>
    </header>
    <div class="widget-shell__body">
      <p v-if="!entry.joined" role="status" class="widget-shell__status">{{ entry.status }}</p>
      <Callout
        v-if="entry.error || notice"
        class="widget-shell__notice"
        role="alert"
        :tone="notice && notice.variant !== 'error' ? 'info' : 'danger'"
        :title="notice?.message || entry.error"
      />
      <Callout
        v-if="entry.voiceRecoveryFailed"
        class="widget-shell__notice"
        tone="danger"
        layout="pill"
        :title="entry.status"
      />
      <WidgetJoinControls
        v-if="!entry.joined"
        v-model:name="entry.name"
        v-model:code="code"
        :title="bootstrap.config.title"
        :known-room="Boolean(site)"
        :known-name="Boolean(site?.name)"
        :busy="entry.busy"
        @create="enter(session.create)"
        @join="join"
      />
      <WidgetCallLayout
        v-else
        :members="participants"
        :room-code="site ? '' : entry.roomId"
        :status="entry.status"
        :voice-recovery-failed="entry.voiceRecoveryFailed"
        :quality="state.localConnectionQuality"
        :muted="isMicrophoneShownMuted() || state.self?.serverMuted === true"
        :output-muted="state.localAppAudioSuppressed || outputBlocked"
        :camera="Boolean(state.localCameraStream)"
        :camera-allowed="entry.cameraAllowed"
        :screen-allowed="entry.screenAllowed && screenCapture"
        :screen-sharing="screenControls.ariaPressed"
        :screen-disabled="screenControls.disabled"
        :screen-viewing="screenViewing"
        :expandable="expandable"
        :expanded="expanded"
        :floating="bootstrap.config.mode === 'floating'"
        :panel="visiblePanel"
        @toggle-device="toggleDevice"
        @device="togglePanel"
        @participant="showParticipant"
        @toggle-screen="run(handleScreenButtonClick)"
        @watch-screen="(id) => run(() => watchScreen(id))"
        @close-screen="run(closeScreen)"
        @leave="leave"
        @collapse="notify('requestCollapse')"
        @expand="(active) => notify('requestExpand', active)"
        @close-panel="panel = null"
      >
        <template v-if="entry.screenAllowed" #screen>
          <WidgetScreen :sound-only="screenSoundOnly" @close="run(closeScreen)" />
        </template>
        <div class="widget-call__panel-head">
          <strong>{{ panelTitle }}</strong>
          <IconButton label="Закрыть" :tooltip-target="shell ?? undefined" @click="panel = null">
            <X aria-hidden="true" />
          </IconButton>
        </div>
        <section v-if="visiblePanel === 'camera'" aria-label="Настройки камеры" class="widget-call__settings">
          <Field label="Камера">
            <Select
              v-model="devices.cameraId"
              size="sm"
              flip
              :portal-target="shell ?? undefined"
              :options="devices.cameraOptions"
              @value-change="run(() => switchCamera(devices.cameraId))"
            />
          </Field>
        </section>
        <section v-else-if="visiblePanel === 'input'" aria-label="Настройки микрофона" class="widget-call__settings">
          <Field label="Микрофон">
            <Select
              v-model="devices.microphoneId"
              size="sm"
              flip
              :portal-target="shell ?? undefined"
              :options="devices.microphoneOptions"
              @value-change="run(switchMicrophone)"
            />
          </Field>
          <Field label="Шумоподавление">
            <Select
              v-model="devices.noiseMode"
              size="sm"
              flip
              :portal-target="shell ?? undefined"
              :options="NOISE_MODE_SELECT_OPTIONS"
              @value-change="run(switchNoiseMode)"
            />
          </Field>
        </section>
        <section v-else-if="visiblePanel === 'output'" aria-label="Настройки динамика" class="widget-call__settings">
          <Field label="Вывод звука">
            <Select
              v-model="devices.outputDeviceId"
              size="sm"
              flip
              :portal-target="shell ?? undefined"
              :options="devices.outputOptions"
              @value-change="run(switchOutputDevice)"
            />
          </Field>
        </section>
        <section
          v-else-if="visiblePanel === 'participant' && selectedParticipant"
          class="widget-call__settings"
          aria-label="Громкость участника"
        >
          <div class="widget-call__volume-head">
            <span>Громкость</span>
            <output aria-hidden="true">{{ Math.round(participantVolume * 100) }}%</output>
          </div>
          <Slider
            :model-value="participantVolume"
            :min="0"
            :max="1"
            :step="0.05"
            aria-label="Громкость"
            :aria-value-text="Math.round(participantVolume * 100) + '%'"
            @value-change="updateVolume"
          />
          <Button size="sm" @click="updateVolume(participantVolume === 0 ? 1 : 0)">
            {{ participantVolume === 0 ? 'Включить локально' : 'Отключить локально' }}
          </Button>
        </section>
      </WidgetCallLayout>
    </div>
    <footer class="widget-shell__credit">
      Powered by <a :href="WIDGET_SERVICE_URL" target="_blank" rel="noopener noreferrer">VoiceRoom</a>
    </footer>
  </main>
</template>
