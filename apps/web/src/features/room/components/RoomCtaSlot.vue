<script setup lang="ts">
import { Avatar, IconButton, Button, OverlayPresence } from '@voiceroom/ui-kit/components';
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
import type { GuestNight } from '@/entities/hats/guest-night';
import { useMidnightStore } from '../new-year/midnight.store';
import { isNewYearSeason } from '@/shared/season/new-year';
import { resolveRoomCta } from '../room-cta';

const session = useSessionStore();
const tryOn = useGuestTryOnStore();
const midnight = useMidnightStore();

// Decided once per page: the platform does not change under a visit.
const appAvailable = ref(false);
const embedded = ref(false);
const mobile = ref(false);
// A card closed on 31 December may come back once after midnight; any other close is for the visit.
const closed = ref<'before' | 'final' | null>(null);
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

const guest = computed(() => !embedded.value && !session.user);
/** `day` is the midnight store's card for a guest who opens a call after 8:00 on 1 January. */
const stage = computed<GuestNight | 'day'>(() => {
  if (!guest.value) return null;
  if (midnight.guestOffer) return midnight.reason === 'day' ? 'day' : 'night';
  return tryOn.night;
});
const night = computed<GuestNight>(() => (stage.value === 'day' ? null : stage.value));
const dismissed = computed(
  () => closed.value === 'final' || (closed.value === 'before' && (stage.value === null || stage.value === 'before'))
);
// The greeting has the screen to itself, as a scene or as a strip.
const greeting = computed(() => midnight.phase === 'count' || midnight.phase === 'greeting');

const cta = computed(() =>
  greeting.value
    ? null
    : resolveRoomCta({
        joined: roomClientState.joined,
        guest: guest.value,
        appAvailable: appAvailable.value,
        hasUsedDesktopApp: session.user?.hasUsedDesktopApp ?? false,
        dismissed: dismissed.value
      })
);
const hint = computed(() => mobile.value && roomClientState.joined && !greeting.value);
// After midnight the card gets a room of its own under the tiles.
const reserve = computed(() => cta.value === 'account' && (midnight.guestOffer || stage.value === 'night'));

// In the season the guest's offer is the hat; the app offer keeps its own words.
const festive = computed(() => cta.value === 'account' && (stage.value !== null || isNewYearSeason()));
const offerHat = computed(() => {
  if (stage.value === 'night') return 'midnight';
  return stage.value === 'before' ? 'ghost-midnight' : 'ghost';
});
const people = computed(() => roomClientState.peers.size + 1);
const hatPreview = computed(() => {
  const hat = tryOn.pending;
  if (!hat) return undefined;
  const name = roomClientState.self?.name || t('Гость');
  return {
    hat: guestHatAfterRegistration(hat, people.value, night.value),
    name,
    line: guestHatDialogLine(hat, people.value, night.value)
  };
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
  if (festive.value && stage.value === 'before') {
    return {
      label: t('Создать аккаунт'),
      title: t('Успейте за шапкой «Новогодняя ночь»'),
      text: t('Её дают за голос 1 января до 8:00. Гостям не достанется — создайте аккаунт заранее.'),
      action: t('Создать аккаунт')
    };
  }
  if (festive.value && stage.value === 'night') {
    return {
      label: t('Создать аккаунт'),
      title: t('Шапка «Новогодняя ночь» ждёт'),
      text: t('Создайте аккаунт и вернитесь в звонок до 8:00.'),
      action: t('Создать аккаунт')
    };
  }
  if (festive.value && stage.value === 'day') {
    return {
      label: t('Создать аккаунт'),
      title: t('Наденьте новогоднюю шапку'),
      text: t('Красная наденется сразу после регистрации.'),
      action: t('Создать аккаунт')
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
  if (cta.value !== 'account') {
    benefitsOpen.value = true;
    return;
  }
  // The card that promises a hat takes it through the registration.
  if (stage.value) tryOn.keepPending(stage.value === 'day' ? 'santa' : 'midnight');
  authMode.value = 'register';
}

function close(): void {
  closed.value = stage.value === 'before' ? 'before' : 'final';
  if (midnight.guestOffer) midnight.dismiss();
}
</script>

<template>
  <div v-if="cta || hint" :class="['room-cta-slot', { 'room-cta-slot--reserve': reserve }]">
    <aside v-if="cta" :class="['room-cta-slot__card', `room-cta-slot__card--${cta}`]" :aria-label="copy.label">
      <span :class="['room-cta-slot__icon', { 'room-cta-slot__icon--hat': festive }]" aria-hidden="true">
        <Avatar v-if="festive" :name="roomClientState.self?.name || t('Гость')" :size="28" :hat="offerHat" />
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
        @click="close"
      >
        <X aria-hidden="true" />
      </IconButton>
    </aside>
    <!-- A mobile browser suspends the microphone when it leaves the foreground. -->
    <p v-if="hint" class="room-cta-slot__hint" role="note">
      {{ t('Звонок идёт, пока браузер открыт и экран включён') }}
    </p>
  </div>

  <OverlayPresence :show="Boolean(authMode)">
    <AuthDialog
      v-if="authMode"
      v-model:mode="authMode"
      :on-authenticated="rejoin"
      :hat-preview="hatPreview"
      @close="closeAuth"
    />
  </OverlayPresence>

  <AppBenefitsModal :open="benefitsOpen" @close="benefitsOpen = false" />
</template>
