<script setup lang="ts">
import { SettingRow, SettingsGroup, Slider } from '@voiceroom/ui-kit/components';
import type { ToastOptions } from '@/features/home/model/toasts.store';
import {
  PHONE_TEXT_SIZE_DEFAULT,
  PHONE_TEXT_SIZE_MAX,
  PHONE_TEXT_SIZE_MIN,
  usePhoneTextSizeStore
} from '@/shared/chat/phone-text-size.store';
import { t } from '@/shared/i18n';
import AppearanceSettings from '../../settings/AppearanceSettings.vue';
import PhoneSubScreen from '../PhoneSubScreen.vue';

const emit = defineEmits<{ back: []; toast: [message: string, options?: ToastOptions] }>();
const textSize = usePhoneTextSizeStore();
</script>

<template>
  <PhoneSubScreen :title="t('Внешний вид')" @back="emit('back')">
    <div class="phone-settings">
      <AppearanceSettings phone @toast="(...args) => emit('toast', ...args)">
        <div class="phone-settings__preview" :style="textSize.style">
          <p>{{ t('Как вам такой размер?') }}</p>
          <p>{{ t('Удобно, читаю без очков') }}</p>
        </div>
        <SettingsGroup variant="card">
          <SettingRow stacked :label="t('Размер текста в чатах')" :value="String(textSize.size)">
            <template #control>
              <Slider
                :model-value="textSize.size"
                :min="PHONE_TEXT_SIZE_MIN"
                :max="PHONE_TEXT_SIZE_MAX"
                :step="1"
                :default-value="PHONE_TEXT_SIZE_DEFAULT"
                :aria-label="t('Размер текста в чатах')"
                size="lg"
                @value-change="textSize.setSize"
              />
            </template>
          </SettingRow>
        </SettingsGroup>
      </AppearanceSettings>
    </div>
  </PhoneSubScreen>
</template>
