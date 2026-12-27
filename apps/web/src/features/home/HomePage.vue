<script setup lang="ts">
import { Button, Callout, MascotIcon, Snowfall, OverlayPresence } from '@voiceroom/ui-kit/components';
import { t } from '@/shared/i18n';
import LanguageControl from '@/shared/i18n/LanguageControl.vue';
import { ArrowRight } from '@lucide/vue';
import type { RoomCreationButton } from '@voiceroom/shared/contracts/rooms';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { createRoom } from '@/api/rooms';
import type { AuthUser } from '@/api/auth';
import AuthDialog from '@/features/auth/AuthDialog.vue';
import type { AuthMode } from '@/features/auth/auth-mode';
import { useSessionStore } from '@/features/auth/session.store';
import { pushInAppRoom } from '@/platform/open-in-app';
import { APP_HOME } from '@/shared/app-home';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import PageLoadFailed from '@/shared/components/PageLoadFailed.vue';
import { usePageChunk } from '@/shared/components/lazy-page';
import { loadLobbyPage } from './load-lobby';
import LegalLinks from '@/shared/components/LegalLinks.vue';
import Topbar from '@/shared/components/Topbar.vue';
import { extractRoomId } from '@/shared/utils/room';
import { usePageStore } from '@/stores/page.store';
import DesktopAppCard from './components/DesktopAppCard.vue';
import LandingHero from './components/LandingHero.vue';
import PermanentRoomOfferDialog from './components/PermanentRoomOfferDialog.vue';
import { dismissPermanentRoomOffer, rememberGuestRoomCreated, shouldOfferPermanentRoom } from './model/returning-guest';
import { usePushNotificationsStore } from './model/push-notifications.store';
import { signOut } from './model/sign-out';
import { useToastsStore, type ToastOptions } from './model/toasts.store';

// `startRoom`: the public site's «Создать комнату» came here. A guest gets a temporary
// room at once; a signed-in visitor gets the lobby's new-room dialog.
const props = withDefaults(defineProps<{ initialAuthMode?: AuthMode | null; startRoom?: boolean }>(), {
  initialAuthMode: null,
  startRoom: false
});

const route = useRoute();
const router = useRouter();
const session = useSessionStore();
const appearance = useAppearanceStore();
const page = usePageStore();
const toasts = useToastsStore();
const push = usePushNotificationsStore();

// Inside the desktop app the card would offer to download the app itself.
const desktopApp = Boolean(window.voiceRoomRuntime?.isDesktop);

const roomCode = ref('');
const creatingTemp = ref(false);
const joining = ref(false);
const loggingOut = ref(false);
const permanentRoomOfferOpen = ref(false);
// The sign-in dialog opened from the offer; it is not the one in the URL,
// because it ends in the lobby's new-room dialog, not on the bare lobby.
const offerAuthMode = ref<AuthMode | null>(null);
const createRoomInLobby = ref<RoomCreationButton | undefined>(props.startRoom ? 'site_cta' : undefined);
const offerButton = ref<RoomCreationButton>('permanent_room_offer');
let pendingSiteStart = props.startRoom;

const user = computed(() => session.user);
const wantsLobby = () => Boolean(session.loaded && !session.loadError && user.value);
const { component: LobbyPage, failed: lobbyFailed } = usePageChunk(wantsLobby, loadLobbyPage);
const authMode = computed<AuthMode | null>(() => {
  const requestedMode = route.query.auth;
  if (requestedMode === 'login' || requestedMode === 'register' || requestedMode === 'recover') return requestedMode;
  return props.initialAuthMode;
});

watch(
  () => user.value?.id ?? null,
  (userId) => {
    void push.syncPushNotificationState(userId);
  },
  { immediate: true }
);

// The new-room dialog greets only the sign-in made from the offer; after a
// sign-out the page stays, and a later plain sign-in opens the bare lobby.
watch(user, (current) => {
  if (!current) createRoomInLobby.value = undefined;
});

function loadInitialSession(force = false): void {
  void session.loadSession(force).then(
    (account) => {
      if (!pendingSiteStart) return;
      pendingSiteStart = false;
      if (account) return;
      createRoomInLobby.value = undefined;
      handleCreateTemp('site_cta');
    },
    () => {} // The session store exposes the retryable failure below.
  );
}

onMounted(() => {
  page.screen = 'start';
  loadInitialSession();
});

onBeforeUnmount(() => {
  page.screen = '';
});

function retrySessionLoad(): void {
  if (!session.loaded) return;
  session.loaded = false;
  loadInitialSession(true);
}

function handleCreateTemp(button: 'guest_home' | 'site_cta'): void {
  if (creatingTemp.value) return;
  if (shouldOfferPermanentRoom()) {
    offerButton.value = button === 'site_cta' ? button : 'permanent_room_offer';
    permanentRoomOfferOpen.value = true;
    return;
  }
  void createTempRoom(button);
}

function continueAsGuest(): void {
  permanentRoomOfferOpen.value = false;
  dismissPermanentRoomOffer();
  void createTempRoom(offerButton.value);
}

function registerFromOffer(): void {
  permanentRoomOfferOpen.value = false;
  offerAuthMode.value = 'register';
}

// The account came for a room whose link stays, so the lobby opens with the
// new-room dialog, permanent by default.
function afterOfferAuthenticated(account: AuthUser): void {
  offerAuthMode.value = null;
  createRoomInLobby.value = offerButton.value;
  session.setUser(account);
}

async function createTempRoom(button: RoomCreationButton): Promise<void> {
  if (creatingTemp.value) return;
  creatingTemp.value = true;
  try {
    const roomId = await createRoom({ isStatic: false, button });
    rememberGuestRoomCreated();
    await openRoom(roomId, 'created');
  } catch (error) {
    creatingTemp.value = false;
    showToast(error instanceof Error && error.message ? error.message : t('Не удалось создать комнату'));
  }
}

function handleJoinRoom(): void {
  if (joining.value) return;
  const roomId = extractRoomId(roomCode.value);
  if (!roomId) {
    showToast(t('Введите код комнаты'));
    return;
  }
  joining.value = true;
  void openRoom(roomId, 'join').catch(() => showToast(t('Не удалось войти в комнату')));
}

async function handleLogout(): Promise<void> {
  if (loggingOut.value) return;
  loggingOut.value = true;
  try {
    await signOut();
    showToast(t('Вы вышли из аккаунта'));
  } catch (error) {
    showToast(error instanceof Error && error.message ? error.message : t('Не удалось выйти из аккаунта'));
  } finally {
    loggingOut.value = false;
  }
}

async function openRoom(roomId: string, reason: 'created' | 'join'): Promise<void> {
  try {
    await pushInAppRoom(router, roomId, reason);
  } finally {
    creatingTemp.value = false;
    joining.value = false;
  }
}

function showToast(message: string, options?: ToastOptions): void {
  toasts.pushToast(message, options);
}

function closeAuthDialog(): void {
  void router.replace(APP_HOME);
}

function switchAuthMode(mode: AuthMode): void {
  void router.replace({ path: APP_HOME, query: { auth: mode } });
}
</script>

<template>
  <div v-if="!session.loaded || (wantsLobby() && !LobbyPage && !lobbyFailed)" class="app-shell">
    <Topbar label="VoiceRoom" show-language />
    <main class="auth-loader" :aria-label="t('Загрузка аккаунта')" aria-busy="true">
      <div class="auth-loader__card">
        <span class="auth-loader__orb"><MascotIcon variant="blink" :size="52" /></span>
        <p class="auth-loader__kicker">{{ t('Проверяем сессию') }}</p>
        <h1 class="auth-loader__title">{{ t('Готовим ваши комнаты') }}</h1>
        <div class="auth-loader__lines" aria-hidden="true">
          <span class="auth-loader__line"></span><span class="auth-loader__line"></span
          ><span class="auth-loader__line"></span>
        </div>
      </div>
    </main>
  </div>
  <div v-else-if="session.loadError" class="app-shell">
    <Topbar label="VoiceRoom" show-language />
    <main class="auth-session-error" :aria-label="t('Ошибка проверки аккаунта')" aria-live="polite">
      <div class="auth-session-error__card">
        <p class="auth-session-error__context">{{ t('Сессия не проверена') }}</p>
        <Callout
          title-as="h1"
          tone="danger"
          :title="t('Не удалось проверить аккаунт')"
          :text="
            t(
              'Проверьте подключение к серверу и повторите попытку. Мы не будем показывать лобби или сбрасывать сессию, пока проверка не пройдет.'
            )
          "
        >
          <template #actions>
            <Button variant="primary" size="sm" @click="retrySessionLoad">{{ t('Повторить') }}</Button>
          </template>
        </Callout>
      </div>
    </main>
  </div>
  <PageLoadFailed v-else-if="wantsLobby() && lobbyFailed" />
  <LobbyPage
    v-else-if="user && LobbyPage"
    :key="user.id"
    :user="user"
    :logging-out="loggingOut"
    :create-room-on-open="createRoomInLobby"
    @logout="handleLogout"
    @toast="showToast"
  />
  <div v-else class="app-shell landing">
    <div v-if="appearance.festiveDecor" class="landing__snow"><Snowfall /></div>
    <div class="landing__container">
      <Topbar :label="t('Новая голосовая комната')" :festive="appearance.festiveDecor">
        <nav class="landing__auth" :aria-label="t('Аккаунт')">
          <RouterLink class="landing__login" :to="{ path: APP_HOME, query: { auth: 'login' } }"
            >{{ t('Войти') }} <ArrowRight :size="15" aria-hidden="true"
          /></RouterLink>
        </nav>
      </Topbar>
    </div>

    <main id="startScreen" class="landing__layout" :aria-label="t('Стартовый экран')">
      <LandingHero
        v-model:room-code="roomCode"
        :creating-temp="creatingTemp"
        :joining="joining"
        @create-temp="handleCreateTemp('guest_home')"
        @join="handleJoinRoom"
      />
      <DesktopAppCard v-if="!desktopApp" />
    </main>
    <footer class="landing__legal">
      <LanguageControl compact />
      <LegalLinks />
    </footer>
  </div>

  <OverlayPresence :show="Boolean(session.loaded && !user && authMode)">
    <AuthDialog
      v-if="session.loaded && !user && authMode"
      :key="authMode"
      :mode="authMode"
      @update:mode="switchAuthMode"
      @close="closeAuthDialog"
    />
  </OverlayPresence>

  <PermanentRoomOfferDialog
    :open="permanentRoomOfferOpen && !user"
    @register="registerFromOffer"
    @continue="continueAsGuest"
    @close="permanentRoomOfferOpen = false"
  />

  <OverlayPresence :show="Boolean(offerAuthMode && !user)">
    <AuthDialog
      v-if="offerAuthMode && !user"
      :key="offerAuthMode"
      :mode="offerAuthMode"
      :on-authenticated="afterOfferAuthenticated"
      @update:mode="(mode: AuthMode) => (offerAuthMode = mode)"
      @close="offerAuthMode = null"
    />
  </OverlayPresence>
</template>
