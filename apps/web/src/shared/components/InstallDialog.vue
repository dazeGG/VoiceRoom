<script setup lang="ts">
import { t } from '@/shared/i18n';
import { Bell, Share, SquarePlus } from '@lucide/vue';
import { Button, Dialog } from '@voiceroom/ui-kit/components';
import { iconMd } from '@voiceroom/ui-kit/icon-defaults';
import { ref } from 'vue';
import { installApp } from '@/platform/install-prompt';

const { native, beforeSignIn, overFullScreen } = defineProps<{
  /** The browser installs by itself (Android); without it the dialog lists the iPhone steps. */
  native?: boolean;
  /** Shown to a guest: the home screen app has its own session, so signing in waits for it. */
  beforeSignIn?: boolean;
  /** It opens over a full-screen dialog (the leave screen). */
  overFullScreen?: boolean;
}>();
const emit = defineEmits<{
  close: [];
  /** «Продолжить в браузере», unlike the cross; `close` follows. */
  decline: [];
}>();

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

const installing = ref(false);

function decline(): void {
  emit('decline');
  emit('close');
}

async function install(): Promise<void> {
  if (installing.value) return;
  installing.value = true;
  await installApp();
  emit('close');
}
</script>

<template>
  <Dialog
    open
    :title="t('Установите VoiceRoom на телефон')"
    v-bind="overFullScreen ? { layer: 'auth' } : {}"
    :on-close="() => emit('close')"
  >
    <p class="push-prompt__text">
      {{ t('Чаты откроются на весь экран, и придут уведомления о сообщениях и звонках.') }}
      <template v-if="!native">{{
        beforeSignIn ? t('Войти нужно будет один раз, уже в приложении.') : t('В приложении нужно будет войти ещё раз.')
      }}</template>
    </p>
    <ol v-if="!native" class="push-prompt__steps">
      <li v-for="step in STEPS" :key="step.text" class="push-prompt__step">
        <component :is="step.icon" v-bind="iconMd" class="push-prompt__icon" aria-hidden="true" />
        {{ step.text }}
      </li>
    </ol>
    <template #footer>
      <div class="push-prompt__actions">
        <Button v-if="native" variant="primary" size="lg" fill :busy="installing" @click="install">
          {{ t('Установить') }}
        </Button>
        <Button variant="ghost" size="lg" fill @click="decline">{{ t('Продолжить в браузере') }}</Button>
      </div>
    </template>
  </Dialog>
</template>
