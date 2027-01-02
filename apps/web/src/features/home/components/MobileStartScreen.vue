<script setup lang="ts">
import { t } from '@/shared/i18n';
import { ArrowRight, MessageSquare, Mic, MonitorPlay } from '@lucide/vue';
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { createRoom } from '@/api/rooms';
import AuthDialog from '@/features/auth/AuthDialog.vue';
import type { AuthMode } from '@/features/auth/auth-mode';
import { useSessionStore } from '@/features/auth/session.store';
import { pushNeedsHomeScreen } from '@/platform/ios-home-screen';
import { pushInAppRoom } from '@/platform/open-in-app';
import InstallDialog from '@/shared/components/InstallDialog.vue';
import { declineInstall, installDeclined } from '@/shared/install-offer';
import { Button, MascotIcon, OverlayPresence } from '@voiceroom/ui-kit/components';
import { iconMd, iconSm } from '@voiceroom/ui-kit/icon-defaults';

const props = withDefaults(defineProps<{ startRoom?: boolean }>(), { startRoom: false });
const emit = defineEmits<{ toast: [message: string] }>();

const router = useRouter();
const session = useSessionStore();
const creating = ref(false);
// Signing in here opens the lobby with chats. The home screen app needs it: it does not share Safari's session.
const authMode = ref<AuthMode | null>(null);

// An iPhone tab is asked to install first: signing in here would not carry over to the app.
const installable = pushNeedsHomeScreen();
const installPrompt = ref<'browse' | 'sign-in' | null>(null);

function requestSignIn(): void {
  if (installable && !installDeclined()) installPrompt.value = 'sign-in';
  else signIn();
}

function continueInBrowser(): void {
  if (installPrompt.value === 'sign-in') signIn();
}

function closeInstall(): void {
  declineInstall();
  installPrompt.value = null;
}

function signIn(): void {
  authMode.value = 'login';
  // The form waits for the session check, which a visit that starts a room skips.
  if (!session.loaded) void session.loadSession().catch(() => {});
}

// A phone may run the room page, so /app offers the one thing it can start:
// a temporary room, joined as a guest.
async function createTempRoom(button: 'site_cta' | 'mobile_start'): Promise<void> {
  if (creating.value) return;
  creating.value = true;
  try {
    const roomId = await createRoom({ isStatic: false, button });
    await pushInAppRoom(router, roomId, 'created');
  } catch (error) {
    emit('toast', error instanceof Error && error.message ? error.message : t('Не удалось создать комнату'));
  } finally {
    creating.value = false;
  }
}

onMounted(() => {
  if (props.startRoom) void createTempRoom('site_cta');
});
</script>

<template>
  <main class="mobile-start" aria-labelledby="mobileStartTitle">
    <section class="mobile-start__card">
      <span class="mobile-start__orb"><MascotIcon variant="look" :size="52" /></span>
      <p class="mobile-start__kicker">{{ t('Комната по ссылке за секунду') }}</p>
      <h1 id="mobileStartTitle" class="mobile-start__title">{{ t('Голосовая комната прямо в браузере') }}</h1>
      <p class="mobile-start__lead">
        {{ t('Создайте временную комнату и отправьте ссылку друзьям. Имя и регистрация не нужны.') }}
      </p>

      <Button
        class="mobile-start__create"
        variant="primary"
        type="button"
        :disabled="creating"
        @click="createTempRoom('mobile_start')"
      >
        <span v-if="creating" class="mobile-start__spinner" aria-hidden="true"></span>
        {{ creating ? t('Создаём…') : t('Создать комнату') }}
        <ArrowRight v-if="!creating" v-bind="iconMd" aria-hidden="true" />
      </Button>

      <Button v-if="!session.user" class="mobile-start__sign-in" variant="outline" @click="requestSignIn">{{
        t('Войти')
      }}</Button>

      <Button
        v-if="installable && !session.user"
        class="mobile-start__sign-in"
        variant="ghost"
        @click="installPrompt = 'browse'"
      >
        {{ t('Установить приложение') }}
      </Button>

      <ul class="mobile-start__features">
        <li class="mobile-start__feature"><Mic v-bind="iconSm" aria-hidden="true" /> {{ t('Голос') }}</li>
        <li class="mobile-start__feature">
          <MessageSquare v-bind="iconSm" aria-hidden="true" /> {{ t('Чат комнаты') }}
        </li>
        <li class="mobile-start__feature"><MonitorPlay v-bind="iconSm" aria-hidden="true" /> {{ t('Чужой экран') }}</li>
      </ul>

      <p class="mobile-start__note">
        {{ t('Комната живёт, пока в ней есть люди. Свои комнаты, друзья и личные сообщения доступны после входа.') }}
      </p>
    </section>
    <OverlayPresence :show="Boolean(installPrompt)">
      <InstallDialog v-if="installPrompt" before-sign-in @decline="continueInBrowser" @close="closeInstall" />
    </OverlayPresence>
    <OverlayPresence :show="Boolean(authMode && !session.user)">
      <AuthDialog v-if="authMode && !session.user" :key="authMode" v-model:mode="authMode" @close="authMode = null" />
    </OverlayPresence>
  </main>
</template>
