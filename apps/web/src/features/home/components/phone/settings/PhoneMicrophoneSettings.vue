<script setup lang="ts">
import { GATE_ON_DEFAULT_DB, NOISE_MODE_SELECT_OPTIONS, switchNoiseMode } from '@voiceroom/call/engine';
import { SegmentControl, Select, SettingRow, SettingsGroup, Slider, Switch } from '@voiceroom/ui-kit/components';
import { GATE_THRESHOLD_MAX_DB, GATE_THRESHOLD_MIN_DB } from '@/features/home/model/sound-settings';
import { useMicrophoneSettings } from '@/features/home/model/use-microphone-settings';
import type { ToastOptions } from '@/features/home/model/toasts.store';
import EmojiText from '@/shared/chat/EmojiText.vue';
import { t } from '@/shared/i18n';
import PhoneSubScreen from '../PhoneSubScreen.vue';

const emit = defineEmits<{ back: []; toast: [message: string, options?: ToastOptions] }>();
const {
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
} = useMicrophoneSettings((...args) => emit('toast', ...args));
</script>

<template>
  <PhoneSubScreen :title="t('Дополнительно')" @back="emit('back')">
    <div class="phone-settings">
      <SettingsGroup variant="card" :heading="t('Микрофон')">
        <SettingRow stacked :label="t('Шумоподавление')">
          <template #control>
            <SegmentControl
              layout="equal"
              size="lg"
              :options="NOISE_MODE_SELECT_OPTIONS"
              :value="devices.noiseMode"
              v-bind="{ ariaLabel: t('Шумоподавление') }"
              @change="switchNoiseMode"
            />
          </template>
        </SettingRow>
        <SettingRow stacked :label="t('Громкость микрофона')" :value="`${Math.round(micVolume)}%`">
          <template #control>
            <Slider
              :model-value="micVolume"
              :min="0"
              :max="200"
              :step="1"
              :default-value="100"
              size="lg"
              :aria-label="t('Громкость микрофона')"
              :aria-value-text="`${Math.round(micVolume)}%`"
              @value-change="onMicrophoneVolumeChange"
            />
          </template>
        </SettingRow>
        <SettingRow :label="t('Гейт')" :description="t('Не пропускает тихий фон и дыхание')">
          <template #control>
            <Switch :model-value="gateOn" v-bind="{ ariaLabel: t('Шумовой гейт') }" @update:model-value="toggleGate" />
          </template>
        </SettingRow>
        <SettingRow v-if="gateOn" stacked :label="t('Порог гейта в децибелах')" :value="gateLabel">
          <template #control>
            <Slider
              :model-value="gateDb"
              :min="GATE_THRESHOLD_MIN_DB"
              :max="GATE_THRESHOLD_MAX_DB"
              :step="1"
              :default-value="GATE_ON_DEFAULT_DB"
              :show-fill="false"
              size="lg"
              :aria-label="t('Порог гейта в децибелах')"
              :aria-value-text="gateLabel"
              @value-change="onGateChange"
            >
              <template #background>
                <span
                  class="settings__gate-fill"
                  :class="{ 'settings__gate-fill--closed': !gateOpen }"
                  :style="{ transform: `scaleX(${levelScale})` }"
                />
              </template>
            </Slider>
          </template>
        </SettingRow>
        <SettingRow v-if="microphones.length > 0" stacked :label="t('Устройство')">
          <template #control>
            <Select
              v-model="micId"
              :options="microphoneOptions"
              :label="t('Микрофон')"
              size="lg"
              @value-change="onMicChange"
            >
              <template #option-label="{ text }"><EmojiText :text="text" /></template>
            </Select>
          </template>
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup v-if="speakers.length > 0" variant="card" :heading="t('Динамик')">
        <SettingRow stacked :label="t('Устройство')">
          <template #control>
            <Select
              v-model="speakerId"
              :options="speakerOptions"
              :label="t('Динамик')"
              size="lg"
              @value-change="onSpeakerChange"
            >
              <template #option-label="{ text }"><EmojiText :text="text" /></template>
            </Select>
          </template>
        </SettingRow>
      </SettingsGroup>
    </div>
  </PhoneSubScreen>
</template>
