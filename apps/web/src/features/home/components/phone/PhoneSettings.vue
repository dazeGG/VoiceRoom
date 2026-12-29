<script setup lang="ts">
import { Button, Dialog, SettingRow, SettingsGroup } from '@voiceroom/ui-kit/components';
import { iconSm } from '@voiceroom/ui-kit/icon-defaults';
import { AudioLines, Bell, Info, Lock, Palette, ShieldCheck } from '@lucide/vue';
import { computed, onMounted, ref, useId } from 'vue';
import { fetchAccountSessions, type RecoveryCodesStatus } from '@/api/auth';
import { t } from '@/shared/i18n';
import { useThemeStore } from '@/shared/theme/theme.store';
import type { PhoneScreenName } from '../../model/phone-screens';
import { usePushNotificationsStore } from '../../model/push-notifications.store';
import { usePrivacySettings } from '../../model/use-privacy-settings';
import PhoneSubScreen from './PhoneSubScreen.vue';

const props = defineProps<{ loggingOut: boolean; recoveryCodes?: RecoveryCodesStatus | undefined }>();
const emit = defineEmits<{ back: []; open: [name: PhoneScreenName]; logout: [] }>();
const push = usePushNotificationsStore();
const theme = useThemeStore();
const { privacy, options } = usePrivacySettings();
const privacyValue = computed(() => {
  const audience = privacy.value?.messagesFrom;
  return audience === 'friends' ? t('Друзья') : options.value.find(({ value }) => value === audience)?.label;
});
const devices = ref<number>();
const securityValue = computed(() => {
  if (props.recoveryCodes?.remaining === 0) return t('Нет кодов');
  return devices.value === undefined ? undefined : t('Устройств: {p0}', { p0: devices.value });
});
const confirming = ref(false);
const cancelId = useId();

onMounted(() => {
  void fetchAccountSessions()
    .then((sessions) => (devices.value = sessions.length))
    .catch(() => {});
});
</script>

<template>
  <PhoneSubScreen :title="t('Настройки')" @back="emit('back')">
    <div class="phone-sub__content">
      <SettingsGroup variant="card">
        <SettingRow
          interactive
          :label="t('Уведомления')"
          :value="push.active ? t('Включены') : t('Выключены')"
          @activate="emit('open', 'notifications')"
        >
          <template #leading><Bell v-bind="iconSm" aria-hidden="true" /></template>
        </SettingRow>
        <SettingRow
          interactive
          :label="t('Внешний вид')"
          :value="theme.active.name"
          @activate="emit('open', 'appearance')"
        >
          <template #leading><Palette v-bind="iconSm" aria-hidden="true" /></template>
        </SettingRow>
        <SettingRow interactive :label="t('Звук и звонки')" @activate="emit('open', 'sound')">
          <template #leading><AudioLines v-bind="iconSm" aria-hidden="true" /></template>
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup variant="card">
        <SettingRow
          interactive
          :label="t('Конфиденциальность')"
          :value="privacyValue"
          @activate="emit('open', 'privacy')"
        >
          <template #leading><Lock v-bind="iconSm" aria-hidden="true" /></template>
        </SettingRow>
        <SettingRow interactive :label="t('Безопасность')" :value="securityValue" @activate="emit('open', 'security')">
          <template #leading><ShieldCheck v-bind="iconSm" aria-hidden="true" /></template>
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup variant="card">
        <SettingRow interactive :label="t('О приложении')" @activate="emit('open', 'about')">
          <template #leading><Info v-bind="iconSm" aria-hidden="true" /></template>
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup variant="card">
        <SettingRow
          interactive
          centered
          tone="danger"
          :disabled="loggingOut"
          :label="t('Выйти из аккаунта')"
          aria-haspopup="dialog"
          @activate="confirming = true"
        />
      </SettingsGroup>
    </div>

    <Dialog
      :open="confirming"
      layout="sheet"
      :title="t('Выйти из аккаунта?')"
      :description="t('Чтобы вернуться, понадобятся логин и пароль.')"
      :close-disabled="loggingOut"
      :initial-focus="'#' + cancelId"
      :on-close="() => (confirming = false)"
    >
      <div class="phone-sub__actions">
        <Button size="lg" variant="danger" :busy="loggingOut" @click="emit('logout')">{{ t('Выйти') }}</Button>
        <Button :id="cancelId" size="lg" variant="outline" :disabled="loggingOut" @click="confirming = false">{{
          t('Отмена')
        }}</Button>
      </div>
    </Dialog>
  </PhoneSubScreen>
</template>
