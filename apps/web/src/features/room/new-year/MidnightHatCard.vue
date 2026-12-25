<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watchEffect } from 'vue';
import { Avatar, Button, Callout } from '@voiceroom/ui-kit/components';
import { getAvatarPresentation } from '@voiceroom/ui/avatar-presentation';
import { state as roomClientState } from '@voiceroom/call/engine/core/room-runtime.store';
import { useGuestTryOnStore } from '@/entities/hats/guest-try-on.store';
import { t } from '@/shared/i18n';
import { useMidnightStore } from './midnight.store';

// The hat of the night: in the greeting itself and in the banner that follows it.
const props = defineProps<{ placement: 'scene' | 'banner'; large?: boolean }>();
const emit = defineEmits<{ dismiss: [] }>();

const midnight = useMidnightStore();
const tryOn = useGuestTryOnStore();
const saving = ref(false);

const day = computed(() => midnight.reason === 'day');
const name = computed(() => roomClientState.self?.name || t('Гость'));
const avatar = computed(() => (roomClientState.self ? getAvatarPresentation(roomClientState.self) : null));
const size = computed(() => (props.large ? 'lg' : 'md'));

const copy = computed(() => {
  if (midnight.hat === 'guest') {
    return day.value
      ? { title: t('Наденьте новогоднюю шапку'), text: t('Красная наденется сразу после регистрации.') }
      : { title: t('Шапка «Новогодняя ночь» ждёт'), text: t('Создайте аккаунт и вернитесь в звонок до 8:00.') };
  }
  if (midnight.hat === 'waiting') {
    return {
      title: t('Шапка «Новогодняя ночь»'),
      text: t('За голос в новогоднюю ночь. Придёт в течение минуты.')
    };
  }
  return {
    title: t('Шапка «Новогодняя ночь» — ваша'),
    text:
      midnight.reason === 'joinedLater'
        ? t('За то, что зашли в голос в новогоднюю ночь.')
        : t('За то, что встретили полночь в голосе.')
  };
});

async function wear(): Promise<void> {
  saving.value = true;
  await midnight.wear();
  saving.value = false;
  // Firefox sends no focusout when the focused button is removed.
  await nextTick();
  focus.value = root.value?.contains(document.activeElement) ?? false;
}

function register(): void {
  tryOn.pick(day.value ? 'santa' : 'midnight');
  tryOn.startRegistration();
}

// A pointer or the focus inside the card keeps the greeting from folding away for a while.
const root = useTemplateRef<HTMLElement>('root');
const pointer = ref(false);
const focus = ref(false);
watchEffect(() => midnight.hold(pointer.value || focus.value));
// Removed under a resting pointer, the card gets no pointerleave.
onBeforeUnmount(() => midnight.hold(false));

function leaveFocus(event: FocusEvent): void {
  const card = event.currentTarget;
  const next = event.relatedTarget;
  focus.value = card instanceof Node && next instanceof Node && card.contains(next);
}
</script>

<template>
  <div
    ref="root"
    :class="['midnight-card', `midnight-card--${placement}`]"
    @pointerenter="pointer = true"
    @pointerleave="pointer = false"
    @focusin="focus = true"
    @focusout="leaveFocus"
  >
    <Callout
      layout="banner"
      :title="copy.title"
      :text="copy.text"
      :dismissible="placement === 'banner'"
      @dismiss="emit('dismiss')"
    >
      <template #icon>
        <span class="midnight-card__face">
          <Avatar
            :name="name"
            :src="avatar?.src ?? null"
            :size="40"
            :background="avatar?.background ?? null"
            :foreground="avatar?.foreground ?? null"
            :hat="day ? 'santa' : 'midnight'"
          />
        </span>
      </template>
      <template v-if="midnight.hat !== 'worn'" #actions>
        <Button v-if="midnight.hat === 'guest'" variant="outline" :size="size" @click="register">{{
          t('Создать аккаунт')
        }}</Button>
        <Button v-else-if="midnight.hat === 'waiting'" variant="outline" :size="size" busy>{{ t('Получаем…') }}</Button>
        <Button
          v-else
          :variant="placement === 'scene' ? 'primary' : 'outline'"
          :size="size"
          :busy="saving"
          @click="void wear()"
          >{{ t('Надеть шапку') }}</Button
        >
      </template>
    </Callout>
  </div>
</template>
