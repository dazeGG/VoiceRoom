<script setup lang="ts">
import { t } from '@/shared/i18n';
import { Button, Dialog } from '@voiceroom/ui-kit/components';
import InstallDialog from '@/shared/components/InstallDialog.vue';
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

function decline(): void {
  emit('decline');
  emit('close');
}

async function enable(): Promise<void> {
  if (push.busy) return;
  try {
    const enabled = await push.setPushNotificationsEnabled(true);
    // The browser's request was dismissed: the prompt stays for another try.
    if (!enabled && Notification.permission === 'default') return;
  } catch {
    if (Notification.permission === 'denied') emit('toast', t('Разрешите уведомления в настройках телефона'));
    else emit('toast', t('Не удалось изменить push-уведомления'), { variant: 'error' });
  }
  preferences.syncNotificationPermission();
  emit('close');
}
</script>

<template>
  <InstallDialog
    v-if="kind !== 'permission'"
    :native="kind === 'native-install'"
    :before-sign-in="beforeSignIn"
    @decline="emit('decline')"
    @close="emit('close')"
  />
  <Dialog v-else open :title="t('Узнавайте о новых сообщениях')" :on-close="() => emit('close')">
    <p class="push-prompt__text">
      {{ t('Уведомление придёт, даже когда VoiceRoom закрыт. Отдельные чаты можно отключить в настройках.') }}
    </p>
    <p v-if="push.asking" class="push-prompt__text push-prompt__text--asking" role="status">
      {{ t('Ответьте на запрос браузера') }}
    </p>
    <template #footer>
      <div class="push-prompt__actions">
        <Button variant="primary" size="lg" fill :busy="push.busy" @click="enable">
          {{ t('Включить уведомления') }}
        </Button>
        <Button variant="ghost" size="lg" fill @click="decline">{{ t('Не сейчас') }}</Button>
      </div>
    </template>
  </Dialog>
</template>
