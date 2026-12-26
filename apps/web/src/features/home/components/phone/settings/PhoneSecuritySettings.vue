<script setup lang="ts">
import { t } from '@/shared/i18n';
import type { ToastOptions } from '@/features/home/model/toasts.store';
import AccountSecuritySettings from '../../AccountSecuritySettings.vue';
import PhoneSubScreen from '../PhoneSubScreen.vue';

defineProps<{ login: string; highlight: 'recovery-codes' | 'password' | null }>();
const emit = defineEmits<{ back: []; open: [screen: 'password']; toast: [message: string, options?: ToastOptions] }>();
</script>

<template>
  <PhoneSubScreen :title="t('Безопасность')" @back="emit('back')">
    <AccountSecuritySettings
      phone
      :login="login"
      :highlight-recovery-codes="highlight === 'recovery-codes'"
      @open="emit('open', $event)"
      @toast="(...args) => emit('toast', ...args)"
    />
  </PhoneSubScreen>
</template>
