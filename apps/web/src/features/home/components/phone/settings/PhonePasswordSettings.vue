<script setup lang="ts">
import { Button, Field, Spinner, TextField } from '@voiceroom/ui-kit/components';
import { PASSWORD_MIN_LENGTH } from '@/features/auth/account';
import { usePasswordSettings } from '@/features/home/model/use-password-settings';
import type { ToastOptions } from '@/features/home/model/toasts.store';
import { t } from '@/shared/i18n';
import PhoneSubScreen from '../PhoneSubScreen.vue';

defineProps<{ login: string }>();
const emit = defineEmits<{ back: []; toast: [message: string, options?: ToastOptions] }>();
const { currentPassword, newPassword, newPasswordConfirm, changingPassword, valid, submitPasswordChange } =
  usePasswordSettings((...args) => emit('toast', ...args));
</script>

<template>
  <PhoneSubScreen :title="t('Смена пароля')" @back="emit('back')">
    <form class="phone-settings" @submit.prevent="valid && submitPasswordChange()">
      <div hidden>
        <TextField :model-value="login" name="username" autocomplete="username" readonly />
      </div>
      <Field :label="t('Текущий пароль')">
        <TextField
          v-model="currentPassword"
          size="lg"
          name="current-password"
          type="password"
          autocomplete="current-password"
        />
      </Field>
      <Field :label="t('Новый пароль')" :hint="t('Минимум {p0} символов', { p0: PASSWORD_MIN_LENGTH })">
        <TextField v-model="newPassword" size="lg" name="new-password" type="password" autocomplete="new-password" />
      </Field>
      <Field :label="t('Повторите пароль')">
        <TextField
          v-model="newPasswordConfirm"
          size="lg"
          name="new-password-confirm"
          type="password"
          autocomplete="new-password"
        />
      </Field>
      <Button variant="primary" size="lg" type="submit" :disabled="!valid || changingPassword">
        <Spinner v-if="changingPassword" aria-hidden="true" /> {{ t('Сменить пароль') }}
      </Button>
      <p class="phone-settings__note">{{ t('После смены пароля завершатся все сеансы, включая этот.') }}</p>
    </form>
  </PhoneSubScreen>
</template>
