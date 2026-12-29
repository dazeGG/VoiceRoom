<script setup lang="ts">
import EmojiText from '@/shared/chat/EmojiText.vue';
import { t } from '@/shared/i18n';
import { computed, ref, useId } from 'vue';
import {
  GATE_ON_DEFAULT_DB,
  NOISE_MODE_SELECT_OPTIONS,
  setMicrophoneMode,
  switchNoiseMode,
  syncNativeVoiceReceive,
  type MicrophoneMode
} from '@voiceroom/call/engine';
import {
  SegmentControl,
  Slider,
  Switch,
  type SegmentOption,
  SettingRow,
  SettingsGroup,
  Select,
  Button
} from '@voiceroom/ui-kit/components';
import { readSoundSettings, GATE_THRESHOLD_MAX_DB, GATE_THRESHOLD_MIN_DB } from '../../model/sound-settings';
import { useSoundSettings } from '../../model/use-sound-settings';
import { useMicrophoneSettings } from '../../model/use-microphone-settings';
import { readDesktopNativeVoicePreference, writeDesktopNativeVoicePreference } from '@/platform/desktop-native-voice';
import type { ToastOptions } from '../../model/toasts.store';
import HotkeyRow from './HotkeyRow.vue';

const props = defineProps<{ desktopApp: boolean; guest?: boolean; nativeVoiceDefaultEnabled?: boolean | undefined }>();
const emit = defineEmits<{ toast: [message: string, options?: ToastOptions] }>();

const {
  masterVolume,
  notificationVolume,
  confirmRoomSwitch,
  previewingSounds,
  onMasterVolumeChange,
  onNotificationVolumeChange,
  toggleRoomSwitchConfirm,
  previewNotificationSound
} = useSoundSettings();
const {
  micId,
  speakerId,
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
} = useMicrophoneSettings((...args) => emit('toast', ...args));
const microphoneMode = ref<MicrophoneMode>(readSoundSettings().microphoneMode);
const nativeVoicePreference = ref(readDesktopNativeVoicePreference());
const nativeVoiceDescriptionId = useId();
const nativeVoiceEnabled = computed(
  () =>
    nativeVoicePreference.value === 'on' ||
    (nativeVoicePreference.value === 'default' && props.nativeVoiceDefaultEnabled === true)
);

function toggleNativeVoice(enabled: boolean): void {
  const preference = enabled ? 'on' : 'off';
  nativeVoicePreference.value = preference;
  writeDesktopNativeVoicePreference(preference);
  if (!enabled) syncNativeVoiceReceive();
}

const MICROPHONE_MODE_OPTIONS: SegmentOption<MicrophoneMode>[] = [
  {
    value: 'open',
    get label() {
      return t('Открытый микрофон');
    }
  },
  { value: 'push-to-talk', label: 'Push-to-talk' }
];

function changeMicrophoneMode(mode: MicrophoneMode): void {
  microphoneMode.value = setMicrophoneMode(mode);
}

function onPushToTalkOff(): void {
  microphoneMode.value = 'open';
  emit('toast', t('Push-to-talk выключен: клавиша не назначена'));
}
</script>

<template>
  <div class="settings__sound">
    <SettingsGroup :heading="t('Микрофон')">
      <SettingRow :label="t('Устройство')">
        <template #control>
          <div class="settings__sound-field">
            <Select
              v-model="micId"
              :options="microphoneOptions"
              :label="t('Микрофон')"
              size="md"
              @value-change="onMicChange"
              ><template #option-label="{ text }"><EmojiText :text="text" /></template
            ></Select>
          </div>
        </template>
      </SettingRow>
      <SettingRow
        :label="t('Громкость микрофона')"
        :description="t('Усиление после шумодава и гейта. Выше 100% работает лимитер.')"
      >
        <template #control>
          <div class="settings__sound-field settings__sound-control">
            <Slider
              v-model="micVolume"
              :min="0"
              :max="200"
              :default-value="100"
              :step="1"
              :aria-label="t('Громкость микрофона')"
              :aria-value-text="`${Math.round(micVolume)}%`"
              @value-change="onMicrophoneVolumeChange"
            />
            <output class="settings__sound-value">{{ Math.round(micVolume) }}%</output>
          </div>
        </template>
      </SettingRow>

      <SettingRow :label="t('Шумоподавление')">
        <template #control>
          <div class="settings__sound-field">
            <SegmentControl
              layout="equal"
              class="settings__segment"
              :options="NOISE_MODE_SELECT_OPTIONS"
              :value="devices.noiseMode"
              v-bind="{ ariaLabel: t('Шумоподавление') }"
              @change="switchNoiseMode"
            />
          </div>
        </template>
      </SettingRow>

      <SettingRow
        :label="t('Гейт')"
        :description="t('Микрофон открывается, только когда звук громче порога — отсекает фоновый шум и дыхание.')"
      >
        <template #control>
          <Switch :model-value="gateOn" v-bind="{ ariaLabel: t('Шумовой гейт') }" @update:model-value="toggleGate" />
        </template>
      </SettingRow>

      <div class="settings__gate-body settings__sound-field" :class="{ 'settings__gate-body--disabled': !gateOn }">
        <div class="settings__gate">
          <Slider
            v-model="gateDb"
            :min="GATE_THRESHOLD_MIN_DB"
            :max="GATE_THRESHOLD_MAX_DB"
            :step="1"
            :default-value="GATE_ON_DEFAULT_DB"
            :disabled="!gateOn"
            :show-fill="false"
            :aria-label="t('Порог гейта в децибелах')"
            :aria-value-text="gateLabel"
            @value-change="onGateChange"
          >
            <template #background>
              <span
                class="settings__gate-fill"
                :class="{ 'settings__gate-fill--closed': !gateOpen }"
                :style="{ transform: `scaleX(${levelScale})` }"
              >
              </span>
            </template>
          </Slider>
          <span class="settings__gate-value">{{ gateLabel }}</span>
        </div>
      </div>
    </SettingsGroup>

    <SettingsGroup :heading="t('Динамик')">
      <SettingRow :label="t('Устройство')">
        <template #control>
          <div class="settings__sound-field">
            <Select
              v-model="speakerId"
              :options="speakerOptions"
              :label="t('Динамик')"
              size="md"
              @value-change="onSpeakerChange"
              ><template #option-label="{ text }"><EmojiText :text="text" /></template
            ></Select>
          </div>
        </template>
      </SettingRow>
      <SettingRow
        :label="t('Общая громкость')"
        :description="t('Голоса, стримы и интерфейс. Выше 100% работает лимитер.')"
      >
        <template #control>
          <div class="settings__sound-field settings__sound-control">
            <Slider
              v-model="masterVolume"
              :min="0"
              :max="200"
              :default-value="100"
              :step="1"
              :aria-label="t('Общая громкость')"
              :aria-value-text="`${Math.round(masterVolume)}%`"
              @value-change="onMasterVolumeChange"
            />
            <output class="settings__sound-value">{{ Math.round(masterVolume) }}%</output>
          </div>
        </template>
      </SettingRow>

      <SettingRow :label="t('Звуки интерфейса')">
        <template #control>
          <div class="settings__sound-field">
            <div class="settings__sound-control">
              <Slider
                v-model="notificationVolume"
                :min="0"
                :max="200"
                :default-value="100"
                :step="1"
                :aria-label="t('Звуки интерфейса')"
                :aria-value-text="`${Math.round(notificationVolume)}%`"
                @value-change="onNotificationVolumeChange"
              />
              <output class="settings__sound-value">{{ Math.round(notificationVolume) }}%</output>
            </div>
            <div class="settings__sound-actions">
              <Button
                variant="ghost"
                size="sm"
                class="settings__sound-preview"
                :disabled="previewingSounds"
                @click="previewNotificationSound"
              >
                {{ previewingSounds ? t('Проверяем…') : t('Проверить звуки') }}
              </Button>
            </div>
          </div>
        </template>
      </SettingRow>
    </SettingsGroup>

    <SettingsGroup v-if="!guest" :heading="t('Комнаты')">
      <SettingRow
        :label="t('Спрашивать перед переходом в другую комнату')"
        :description="t('Когда вы уже в голосе, VoiceRoom уточнит, прежде чем переключить звонок.')"
      >
        <template #control>
          <Switch
            :model-value="confirmRoomSwitch"
            v-bind="{ ariaLabel: t('Спрашивать перед переходом в другую комнату') }"
            @update:model-value="toggleRoomSwitchConfirm"
          />
        </template>
      </SettingRow>
    </SettingsGroup>

    <SettingsGroup v-if="desktopApp && nativeVoicePreference" :heading="t('Звуковой движок')">
      <SettingRow :label="t('Нативный звук (бета)')">
        <template #description>
          <span :id="nativeVoiceDescriptionId">{{
            t(
              'Голоса идут через системный звуковой движок. Если звук работает неправильно, выключите. Включение сработает при следующем подключении.'
            )
          }}</span>
        </template>
        <template #control>
          <Switch
            :model-value="nativeVoiceEnabled"
            v-bind="{ ariaLabel: t('Нативный звук (бета)') }"
            :aria-describedby="nativeVoiceDescriptionId"
            @update:model-value="toggleNativeVoice"
          />
        </template>
      </SettingRow>
    </SettingsGroup>

    <SettingsGroup v-if="desktopApp">
      <SettingRow
        :label="t('Режим микрофона')"
        :description="t('В Push-to-talk микрофон открыт, пока вы удерживаете назначенную клавишу.')"
        stacked
      >
        <template #control>
          <SegmentControl
            layout="equal"
            class="settings__segment"
            :options="MICROPHONE_MODE_OPTIONS"
            :value="microphoneMode"
            v-bind="{ ariaLabel: t('Режим микрофона') }"
            @change="changeMicrophoneMode"
          />
        </template>
      </SettingRow>

      <HotkeyRow
        action="push-to-talk"
        label="Push-to-talk"
        :description="t('Удерживайте, чтобы открыть микрофон')"
        v-bind="{ ariaLabel: t('Клавиша Push-to-talk') }"
        :disabled="microphoneMode !== 'push-to-talk'"
        @push-to-talk-off="onPushToTalkOff"
      />
    </SettingsGroup>
  </div>
</template>
