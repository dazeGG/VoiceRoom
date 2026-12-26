<script setup lang="ts">
import { t } from '@/shared/i18n';
import { Bell, Share, SquarePlus } from '@lucide/vue';
import { Button, Dialog } from '@voiceroom/ui-kit/components';
import { iconMd } from '@voiceroom/ui-kit/icon-defaults';
import { useNotificationPreferencesStore } from '@/shared/notifications/preferences.store';
import { usePushNotificationsStore } from '../model/push-notifications.store';
import type { PushPromptKind } from '../model/push-prompt';
import type { ToastOptions } from '../model/toasts.store';

const { kind, beforeSignIn } = defineProps<{
  kind: PushPromptKind;
  /** Shown to a guest: the home screen app has its own session, so signing in waits for it. */
  beforeSignIn?: boolean;
}>();
const emit = defineEmits<{
  close: [];
  /** «Продолжить в браузере» or «Не сейчас», unlike the cross; `close` follows. */
  decline: [];
  toast: [message: string, options?: ToastOptions];
}>();

const push = usePushNotificationsStore();
const preferences = useNotificationPreferencesStore();

const STEPS = [
  {
    icon: Share,
    get text() {
      return t('Нажмите «Поделиться» в Safari');
    }
  },
  {
    icon: SquarePlus,
    get text() {
      return t('Выберите «На экран „Домой“»');
    }
  },
  {
    icon: Bell,
    get text() {
      return t('Откройте VoiceRoom с экрана «Домой», войдите и включите уведомления');
    }
  }
];

function decline(): void {
  emit('decline');
  emit('close');
}

async function enable(): Promise<void> {
  if (push.busy) return;
  try {
    await push.setPushNotificationsEnabled(true);
  } catch {
    if (Notification.permission === 'denied') emit('toast', t('Разрешите уведомления в настройках телефона'));
    else emit('toast', t('Не удалось изменить push-уведомления'), { variant: 'error' });
  }
  preferences.syncNotificationPermission();
  emit('close');
}
</script>

<template>
  <Dialog
    open
    :title="kind === 'install' ? t('Установите VoiceRoom на телефон') : t('Узнавайте о новых сообщениях')"
    :on-close="() => emit('close')"
  >
    <template v-if="kind === 'install'">
      <p class="push-prompt__text">
        {{ t('Чаты откроются на весь экран, и придут уведомления о сообщениях и звонках.') }}
        <template v-if="beforeSignIn">{{ t('Войти нужно будет один раз, уже в приложении.') }}</template>
      </p>
      <ol class="push-prompt__steps">
        <li v-for="step in STEPS" :key="step.text" class="push-prompt__step">
          <component :is="step.icon" v-bind="iconMd" class="push-prompt__icon" aria-hidden="true" />
          {{ step.text }}
        </li>
      </ol>
    </template>
    <p v-else class="push-prompt__text">
      {{ t('Уведомление придёт, даже когда VoiceRoom закрыт. Отдельные чаты можно отключить в настройках.') }}
    </p>
    <template #footer>
      <div class="push-prompt__actions">
        <Button v-if="kind === 'permission'" variant="primary" size="lg" fill :busy="push.busy" @click="enable">
          {{ t('Включить уведомления') }}
        </Button>
        <Button variant="ghost" size="lg" fill @click="decline">
          {{ kind === 'install' ? t('Продолжить в браузере') : t('Не сейчас') }}
        </Button>
      </div>
    </template>
  </Dialog>
</template>
