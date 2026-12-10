<script setup lang="ts">
import { Avatar, IconButton, Button } from '@voiceroom/ui-kit/components';
import { t } from '@/shared/i18n';
import { MonitorDown, UserPlus, X } from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import AuthDialog from '@/features/auth/AuthDialog.vue';
import type { AuthMode } from '@/features/auth/auth-mode';
import { useSessionStore } from '@/features/auth/session.store';
import { getDesktopBoundaryPolicy } from '@/platform/desktop-boundary';
import { readOpenInAppSignals, shouldOfferOpenInApp } from '@/platform/open-in-app';
import AppBenefitsModal from '@/shared/components/AppBenefitsModal.vue';
import { iconMd } from '@voiceroom/ui-kit/icon-defaults';
import { isRoomEmbedded } from '@voiceroom/call/engine/core/embed';
import { state as roomClientState } from '@voiceroom/call/engine/core/room-runtime.store';
import { rejoinRoomSignedIn } from '@voiceroom/call/engine/room/room';
import { guestHatAfterRegistration, guestHatDialogLine } from '@/entities/hats/guest-hat-copy';
import { useGuestTryOnStore } from '@/entities/hats/guest-try-on.store';
import { isNewYearSeason } from '@/shared/season/new-year';
import { resolveRoomCta } from '../room-cta';

const session = useSessionStore();
const tryOn = useGuestTryOnStore();

// Decided once per page: the platform does not change under a visit.
const appAvailable = ref(false);
const embedded = ref(false);
const mobile = ref(false);
const dismissed = ref(false);
const authMode = ref<AuthMode | null>(null);
const benefitsOpen = ref(false);

onMounted(() => {
  // «Создать аккаунт и надеть» in the try-on popover opens this dialog: the popover's tile can come and go, this slot stays.
  tryOn.setRegisterHandler(() => (authMode.value = 'register'));
  appAvailable.value = shouldOfferOpenInApp(readOpenInAppSignals());
  embedded.value = isRoomEmbedded();
  mobile.value = !getDesktopBoundaryPolicy().desktopAllowed;
});

onBeforeUnmount(() => tryOn.setRegisterHandler(null));

const cta = computed(() =>
  resolveRoomCta({
    joined: roomClientState.joined,
    guest: !embedded.value && !session.user,
    appAvailable: appAvailable.value,
    hasUsedDesktopApp: session.user?.hasUsedDesktopApp ?? false,
    dismissed: dismissed.value
  })
);

// In the season the guest's offer is the hat; the app offer keeps its own words.
const festive = computed(() => cta.value === 'account' && isNewYearSeason());
const people = computed(() => roomClientState.peers.size + 1);
const hatPreview = computed(() => {
  const hat = tryOn.pending;
  if (!hat) return undefined;
  const name = roomClientState.self?.name || t('Гость');
  return { hat: guestHatAfterRegistration(hat, people.value), name, line: guestHatDialogLine(hat, people.value) };
});

function closeAuth(): void {
  authMode.value = null;
  tryOn.discardPending();
}

// One promise per offer: a headline worth reading, and the reason under it.
const copy = computed(() => {
  if (cta.value === 'app') {
    return {
      label: t('Скачать приложение'),
      title: t('В приложении звонок удобнее'),
      text: t('Оверлей поверх игр, горячие клавиши и push-to-talk'),
      action: t('Скачать')
    };
  }
  if (festive.value) {
    return {
      label: t('Создать аккаунт'),
      title: t('Наденьте новогоднюю шапку'),
      text: t('С аккаунтом её увидят все в звонке'),
      action: t('Создать аккаунт')
    };
  }
  if (roomClientState.roomIsStatic) {
    return {
      label: t('Создать аккаунт'),
      title: t('Сохраните эту комнату за собой'),
      text: t('С аккаунтом она останется в списке — вернётесь без ссылки'),
      action: t('Создать аккаунт')
    };
  }
  return {
    label: t('Создать аккаунт'),
    title: t('Заберите этот звонок с собой'),
    text: t('Свои комнаты, друзья и личные сообщения — в одном аккаунте'),
    action: t('Создать аккаунт')
  };
});

function rejoin(): Promise<void> {
  return rejoinRoomSignedIn(roomClientState.roomId);
}

function accept(): void {
  if (cta.value === 'account') authMode.value = 'register';
  else benefitsOpen.value = true;
}
</script>

<template>
  <div v-if="cta || (mobile && roomClientState.joined)" class="room-cta-slot">
    <aside v-if="cta" :class="['room-cta-slot__card', `room-cta-slot__card--${cta}`]" :aria-label="copy.label">
      <span :class="['room-cta-slot__icon', { 'room-cta-slot__icon--hat': festive }]" aria-hidden="true">
        <Avatar v-if="festive" :name="roomClientState.self?.name || t('Гость')" :size="28" hat="ghost" />
        <UserPlus v-else-if="cta === 'account'" v-bind="iconMd" />
        <MonitorDown v-else v-bind="iconMd" />
      </span>
      <div class="room-cta-slot__copy">
        <strong class="room-cta-slot__title">{{ copy.title }}</strong>
        <span class="room-cta-slot__text">{{ copy.text }}</span>
      </div>
      <Button size="sm" class="room-cta-slot__action" variant="primary" type="button" @click="accept">{{
        copy.action
      }}</Button>
      <IconButton
        class="room-cta-slot__close"
        :label="t('Скрыть до следующего захода')"
        :size="28"
        variant="filled"
        @click="dismissed = true"
      >
        <X aria-hidden="true" />
      </IconButton>
    </aside>
    <!-- A mobile browser suspends the microphone when it leaves the foreground. -->
    <p v-if="mobile && roomClientState.joined" class="room-cta-slot__hint" role="note">
      {{ t('Звонок идёт, пока браузер открыт и экран включён') }}
    </p>
  </div>

  <AuthDialog
    v-if="authMode"
    v-model:mode="authMode"
    :on-authenticated="rejoin"
    :hat-preview="hatPreview"
    @close="closeAuth"
  />

  <AppBenefitsModal :open="benefitsOpen" @close="benefitsOpen = false" />
</template>
