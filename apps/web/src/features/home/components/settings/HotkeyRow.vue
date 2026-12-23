<script setup lang="ts">
import { ref } from 'vue';
import { getDefaultHotkeyBinding, readHotkeyBinding, setDesktopGlobalHotkeysSuspended } from '@voiceroom/call/engine';
import type { HotkeyAction } from '@voiceroom/call/engine';
import { HotkeyField, SettingRow } from '@voiceroom/ui-kit/components';
import type { HotkeyBinding } from '@voiceroom/ui-kit/hotkey';
import { saveHotkey } from '../../model/hotkey-settings';

const props = withDefaults(
  defineProps<{
    action: HotkeyAction;
    label: string;
    description: string;
    ariaLabel: string;
    disabled?: boolean;
  }>(),
  { disabled: false }
);

const emit = defineEmits<{
  /** Clearing the push-to-talk key switched the microphone back to open. */
  pushToTalkOff: [];
}>();

const value = ref<HotkeyBinding | null>(readHotkeyBinding(props.action));

function change(binding: HotkeyBinding | null): void {
  if (saveHotkey(props.action, binding)) emit('pushToTalkOff');
}
</script>

<template>
  <SettingRow
    class="settings__notification-dependent"
    :class="{ 'settings__notification-dependent--disabled': disabled }"
    :label="label"
    :description="description"
  >
    <template #control>
      <HotkeyField
        v-model="value"
        :default-value="getDefaultHotkeyBinding(action)"
        :disabled="disabled"
        :aria-label="ariaLabel"
        @recording-change="(recording: boolean) => void setDesktopGlobalHotkeysSuspended(recording)"
        @value-change="change"
      />
    </template>
  </SettingRow>
</template>
