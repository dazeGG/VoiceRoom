<script setup lang="ts">
import { SettingRow, SettingsGroup, Slider, Switch } from '@voiceroom/ui-kit/components';
import { useSoundSettings } from '@/features/home/model/use-sound-settings';
import type { ToastOptions } from '@/features/home/model/toasts.store';
import { t } from '@/shared/i18n';
import PhoneSubScreen from '../PhoneSubScreen.vue';

const emit = defineEmits<{
  back: [];
  open: [screen: 'microphone'];
  toast: [message: string, options?: ToastOptions];
}>();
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
</script>

<template>
  <PhoneSubScreen :title="t('Звук и звонки')" @back="emit('back')">
    <div class="phone-settings">
      <SettingsGroup variant="card" :heading="t('Громкость')">
        <SettingRow stacked :label="t('Голоса и трансляции')" :value="`${Math.round(masterVolume)}%`">
          <template #control>
            <Slider
              :model-value="masterVolume"
              :min="0"
              :max="200"
              :step="1"
              :default-value="100"
              size="lg"
              :aria-label="t('Голоса и трансляции')"
              :aria-value-text="`${Math.round(masterVolume)}%`"
              @value-change="onMasterVolumeChange"
            />
          </template>
        </SettingRow>
        <SettingRow stacked :label="t('Звуки интерфейса')" :value="`${Math.round(notificationVolume)}%`">
          <template #control>
            <Slider
              :model-value="notificationVolume"
              :min="0"
              :max="200"
              :step="1"
              :default-value="100"
              size="lg"
              :aria-label="t('Звуки интерфейса')"
              :aria-value-text="`${Math.round(notificationVolume)}%`"
              @value-change="onNotificationVolumeChange"
            />
          </template>
        </SettingRow>
        <SettingRow
          interactive
          centered
          :label="previewingSounds ? t('Проверяем…') : t('Проверить звуки')"
          :disabled="previewingSounds"
          @activate="previewNotificationSound"
        />
      </SettingsGroup>

      <SettingsGroup variant="card" :heading="t('Комнаты')">
        <SettingRow :label="t('Спрашивать перед переходом')" :description="t('Если вы уже в голосе в другой комнате')">
          <template #control>
            <Switch
              :model-value="confirmRoomSwitch"
              v-bind="{ ariaLabel: t('Спрашивать перед переходом') }"
              @update:model-value="toggleRoomSwitchConfirm"
            />
          </template>
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup variant="card">
        <SettingRow
          interactive
          :label="t('Дополнительно')"
          :description="t('Микрофон и шумоподавление')"
          @activate="emit('open', 'microphone')"
        />
      </SettingsGroup>
    </div>
  </PhoneSubScreen>
</template>
