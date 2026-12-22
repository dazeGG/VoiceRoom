<script setup lang="ts">
import { SettingsGroup } from '@voiceroom/ui-kit/components';
import { t } from '@/shared/i18n';
import type { ToastOptions } from '../../model/toasts.store';
import HotkeyRow from './HotkeyRow.vue';

defineProps<{
  /** This desktop build can register shortcuts outside its own window. */
  globalHotkeys: boolean;
}>();

const emit = defineEmits<{ toast: [message: string, options?: ToastOptions] }>();

function onPushToTalkOff(): void {
  emit('toast', t('Push-to-talk выключен: клавиша не назначена'));
}
</script>

<template>
  <div class="settings__sound">
    <SettingsGroup
      :heading="t('Горячие клавиши')"
      :description="
        globalHotkeys
          ? t(
              'Работают поверх других окон, пока вы в звонке. На macOS может понадобиться разрешение «Мониторинг ввода».'
            )
          : t('Системные сочетания недоступны в этой сборке приложения.')
      "
    >
      <HotkeyRow
        action="mic-mute"
        :label="t('Микрофон')"
        :description="t('Включить или выключить')"
        v-bind="{ ariaLabel: t('Микрофон') }"
        @push-to-talk-off="onPushToTalkOff"
      />
      <HotkeyRow
        action="output-mute"
        :label="t('Звук')"
        :description="t('Выключить звук вместе с микрофоном')"
        v-bind="{ ariaLabel: t('Звук') }"
        @push-to-talk-off="onPushToTalkOff"
      />
      <HotkeyRow
        action="push-to-talk"
        :label="t('Говорить по кнопке (Push-to-talk)')"
        :description="t('Микрофон открыт, пока вы держите клавишу')"
        v-bind="{ ariaLabel: t('Говорить по кнопке (Push-to-talk)') }"
        @push-to-talk-off="onPushToTalkOff"
      />
    </SettingsGroup>
  </div>
</template>
