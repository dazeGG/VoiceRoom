<script setup lang="ts">
import { t } from '@/shared/i18n';
import { computed, onMounted, ref, watch } from 'vue';
import { addRoomByCode } from '@/api/auth';
import AuthDialog from '@/features/auth/AuthDialog.vue';
import type { AuthMode } from '@/features/auth/auth-mode';
import CallFeedbackCard from '@/features/call-feedback/CallFeedbackCard.vue';
import { useCallFeedbackStore } from '@/features/call-feedback/call-feedback.store';
import { guestHatDialogLine } from '@/entities/hats/guest-hat-copy';
import { useGuestTryOnStore } from '@/entities/hats/guest-try-on.store';
import { isNewYearSeason } from '@/shared/season/new-year';
import { useLeaveScreenStore } from '@/features/room/leave-screen.store';
import { getDesktopBoundaryPolicy } from '@/platform/desktop-boundary';
import { pushNeedsHomeScreen } from '@/platform/ios-home-screen';
import { markInAppRoomNavigation } from '@/platform/open-in-app';
import InstallDialog from '@/shared/components/InstallDialog.vue';
import { declineInstall, installDeclined } from '@/shared/install-offer';
import { APP_HOME } from '@/shared/app-home';
import { createLogger, errorContext } from '@/shared/log';
import { Avatar, Button, Separator, Dialog, OverlayPresence } from '@voiceroom/ui-kit/components';

const log = createLogger('room:leave');

const leaveScreen = useLeaveScreenStore();
const feedback = useCallFeedbackStore();
const tryOn = useGuestTryOnStore();

const authMode = ref<AuthMode | null>(null);
const installOpen = ref(false);
// The lobby is desktop-only, so a phone never leaves this page on its own.
const mobile = ref(false);
const accountCreated = ref(false);
const feedbackThanked = ref(false);

onMounted(() => {
  mobile.value = !getDesktopBoundaryPolicy().desktopAllowed;
});

const offerAccount = computed(() => leaveScreen.guest && !accountCreated.value);
// A guest who tried a hat on sees the last one here, as a picture only: the tile no longer wears it.
const triedHat = computed(() => (offerAccount.value && isNewYearSeason() ? tryOn.lastTried : null));
// Until 8:00 on 1 January the guest can still get the hat of the night, and that is the offer.
const midnightWaits = computed(() => offerAccount.value && tryOn.night === 'night');
const shownHat = computed(() => (midnightWaits.value ? 'midnight' : triedHat.value));
const hatPreview = computed(() =>
  tryOn.pending === 'midnight'
    ? { hat: tryOn.pending, name: t('Гость'), line: guestHatDialogLine(tryOn.pending, 1, 'night') }
    : undefined
);

function register(): void {
  // Kept until the guest is back in a call: the claim happens there.
  if (midnightWaits.value) tryOn.keepPending('midnight');
  // An iPhone tab: the home screen app does not share this session, so the steps come first.
  if (pushNeedsHomeScreen() && !installDeclined()) installOpen.value = true;
  else continueInBrowser();
}

function continueInBrowser(): void {
  authMode.value = 'register';
}

function closeInstall(): void {
  declineInstall();
  installOpen.value = false;
  if (!authMode.value) tryOn.discardPending();
}

function closeAuth(): void {
  authMode.value = null;
  tryOn.discardPending();
}
// "How was the call?" is the bottom of this window rather than a second one.
const feedbackCall = computed(() => feedback.call);

// Svelte: {#key feedbackCall}. A new call mounts a new card with nothing chosen.
const feedbackKey = ref(0);
watch(feedbackCall, () => feedbackKey.value++);

// Leaving the window with the question unanswered is passing on it, so the
// next page does not ask it again.
function goHome(): void {
  feedback.skipCallFeedback();
  window.location.href = APP_HOME;
}

function rejoin(): void {
  feedback.skipCallFeedback();
  markInAppRoomNavigation('return');
  window.location.href = `/r/${encodeURIComponent(leaveScreen.roomId)}`;
}

// A permanent room is saved to the new account, so «вернётесь сюда» is true.
// A temporary room is deleted once empty and promises nothing.
async function afterAccountCreated(): Promise<void> {
  if (leaveScreen.isStatic && leaveScreen.roomId) {
    try {
      await addRoomByCode(leaveScreen.roomId);
    } catch (error) {
      log.error('save left room to new account failed', errorContext(error));
    }
  }
  if (mobile.value) {
    authMode.value = null;
    accountCreated.value = true;
    return;
  }
  goHome();
}
</script>

<template>
  <Dialog
    :open="leaveScreen.open"
    size="full"
    trim="bare"
    layer="raised"
    :closable="false"
    close-disabled
    :title="accountCreated ? t('Аккаунт создан') : t('Вы вышли из комнаты')"
  >
    <div class="leave-screen">
      <div class="leave-screen__card">
        <span v-if="shownHat" class="leave-screen__avatar">
          <Avatar :name="t('Гость')" :size="56" :hat="shownHat" />
        </span>
        <h1 id="leaveScreenTitle" class="leave-screen__title">
          {{ accountCreated ? t('Аккаунт создан') : t('Вы вышли из комнаты') }}
        </h1>
        <template v-if="offerAccount">
          <p v-if="midnightWaits" class="leave-screen__text">
            {{ t('Шапка «Новогодняя ночь» ждёт до 8:00: создайте аккаунт и вернитесь в звонок.') }}
          </p>
          <p v-else-if="leaveScreen.isStatic" class="leave-screen__text">
            {{ t('Создайте аккаунт, и эта комната сохранится у вас: вернётесь сюда без ссылки.') }}
          </p>
          <p v-else class="leave-screen__text">
            {{ t('С аккаунтом у вас будут свои постоянные комнаты, друзья и личные сообщения.') }}
            <template v-if="triedHat">{{ t('И шапка, которую вы примерили.') }}</template>
          </p>
        </template>
        <p v-else class="leave-screen__text">
          {{ t('Лобби, друзья и личные сообщения — на компьютере. С телефона можно вернуться в эту комнату.') }}
        </p>
        <div class="leave-screen__actions">
          <template v-if="offerAccount">
            <Button variant="primary" type="button" @click="register">{{ t('Создать аккаунт') }}</Button>
            <Button v-if="mobile" variant="ghost" type="button" @click="rejoin">{{ t('Вернуться в звонок') }}</Button>
            <Button v-else variant="ghost" type="button" @click="goHome">{{ t('Не сейчас') }}</Button>
          </template>
          <Button v-else variant="primary" type="button" @click="rejoin">{{ t('Вернуться в звонок') }}</Button>
        </div>
        <template v-if="feedbackCall">
          <Separator class="leave-screen__divider" decorative />
          <CallFeedbackCard :key="feedbackKey" :call="feedbackCall" hosted @answered="feedbackThanked = true" />
        </template>
        <template v-else-if="feedbackThanked">
          <Separator class="leave-screen__divider" decorative />
          <p class="leave-screen__text leave-screen__thanks" role="status">
            {{ t('Спасибо за отзыв! Это помогает делать звонки лучше.') }}
          </p>
        </template>
      </div>
    </div>
  </Dialog>

  <OverlayPresence :show="installOpen">
    <InstallDialog
      v-if="installOpen"
      before-sign-in
      over-full-screen
      @decline="continueInBrowser"
      @close="closeInstall"
    />
  </OverlayPresence>

  <OverlayPresence :show="Boolean(authMode)">
    <AuthDialog
      v-if="authMode"
      v-model:mode="authMode"
      :on-authenticated="afterAccountCreated"
      :hat-preview="hatPreview"
      @close="closeAuth"
    />
  </OverlayPresence>
</template>
