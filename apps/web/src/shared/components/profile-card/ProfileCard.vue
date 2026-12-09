<script setup lang="ts">
import EmojiText from '@/shared/chat/EmojiText.vue';
import { badgeOf } from '@/shared/badges';
import { t } from '@/shared/i18n';
import { Check, MessageSquare, Pencil, UserMinus, UserPlus } from '@lucide/vue';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { isNewYearSeason } from '@/shared/season/new-year';
import { cardHat } from '@/shared/season/profile-hat';
import { AccountBadge, Avatar, Button, Ellipsis, Pressable } from '@voiceroom/ui-kit/components';
import { iconSm } from '@voiceroom/ui-kit/icon-defaults';
import { dayMonthYear, monthYear } from '@/shared/utils/date-format';
import { getAvatarColor } from '@voiceroom/ui-kit/avatar-colors';
import type { ProfileCardProps } from './types';

const props = withDefaults(defineProps<ProfileCardProps>(), { friendsSince: null, busy: false, size: 'md' });
defineSlots<{
  /** Beside the avatar, at the far end: the settings put the avatar controls here. */
  'avatar-actions'?: () => unknown;
  /** In place of the name and badge: the settings put the name editor here. */
  name?: () => unknown;
  /** Replaces the login row content, for an identity without a login. */
  handle?: () => unknown;
  /** After the @login: the settings put the copy button here. */
  'handle-actions'?: () => unknown;
}>();

// The card itself takes the person's avatar colour, washed into the surface
// from the top, so it reads as theirs even when they use a photo — where the
// accent would otherwise be invisible.
const accent = computed(() => props.person.avatarAccent || getAvatarColor(props.person.avatarColorKey).background);
const friendsSinceLabel = computed(() => {
  if (props.relationship !== 'friend' || !props.friendsSince) return '';
  return dayMonthYear(props.friendsSince);
});
// In the season the earned hats play their effect on the card; out of season the heart hat does it while the pointer is on it.
const hat = computed(() => cardHat(props.person));
const pointerOver = ref(false);
// A hat put on while the card is open drops once.
const dropping = ref(false);
let droppingTimer: ReturnType<typeof setTimeout> | undefined;
watch(hat, (next, previous) => {
  clearTimeout(droppingTimer);
  dropping.value = Boolean(next) && next !== previous;
  if (dropping.value) droppingTimer = setTimeout(() => (dropping.value = false), 1300);
});
onBeforeUnmount(() => clearTimeout(droppingTimer));
const hatMotion = computed(() => {
  if (dropping.value) return 'putOn';
  return isNewYearSeason() || pointerOver.value ? 'loop' : 'still';
});
const memberSinceLabel = computed(() => (props.person.createdAt == null ? '' : monthYear(props.person.createdAt)));
</script>

<template>
  <div
    class="profile-card"
    :class="{ 'profile-card--lg': size === 'lg' }"
    data-profile-card
    :style="{ '--profile-accent': accent }"
  >
    <div class="profile-card__banner"></div>
    <div class="profile-card__body">
      <div class="profile-card__top">
        <span class="profile-card__avatar" @pointerenter="pointerOver = true" @pointerleave="pointerOver = false">
          <component
            :is="onAvatarClick ? Pressable : 'span'"
            :class="{ 'profile-card__avatar-button': onAvatarClick }"
            v-bind="onAvatarClick ? { display: 'inline-flex', 'aria-label': avatarLabel, onClick: onAvatarClick } : {}"
          >
            <Avatar
              :name="person.name"
              :src="person.avatarUrl"
              :color-key="person.avatarColorKey"
              :background="person.avatarAccent || undefined"
              :hat="hat"
              :hat-motion="hatMotion"
              :size="size === 'lg' ? 80 : 56"
              :online="person.presence === 'online'"
              :afk="person.presence === 'away'"
              :dnd="person.presence === 'dnd'"
              :show-dot="relationship !== 'unavailable' && relationship !== 'self'"
              ring="var(--vr-surface-2)"
            />
            <span v-if="onAvatarClick" class="profile-card__avatar-overlay" aria-hidden="true"
              ><Pencil v-bind="iconSm"
            /></span>
          </component>
        </span>
        <slot name="avatar-actions" />
      </div>

      <span class="profile-card__identity">
        <span class="profile-card__name-row">
          <slot name="name">
            <Ellipsis class="profile-card__name" :text="person.name" tag="span"
              ><EmojiText :text="person.name"
            /></Ellipsis>
            <AccountBadge :badge="badgeOf(person.userId)" :size="18" />
          </slot>
        </span>
        <span v-if="person.login || $slots.handle" class="profile-card__handle-row">
          <slot name="handle">
            <Ellipsis class="profile-card__handle" :text="`@${person.login}`" tag="span"
              ><EmojiText :text="`@${person.login}`"
            /></Ellipsis>
            <slot name="handle-actions" />
          </slot>
        </span>
      </span>

      <p v-if="memberSinceLabel" class="profile-card__member-since">
        {{ t('В VoiceRoom с {date}', { date: memberSinceLabel }) }}
      </p>

      <span v-if="friendsSinceLabel" class="profile-card__since">
        <span class="profile-card__since-label">{{ t('Знакомы с') }}</span>
        <span class="profile-card__since-value">{{ friendsSinceLabel }}</span>
      </span>

      <!-- Identity only for 'self': social actions against your own account are invalid. -->
      <template v-if="relationship === 'self'" />
      <p v-else-if="relationship === 'unavailable'" class="profile-card__note">
        {{ t('Гость комнаты — профиль и дружба недоступны.') }}
      </p>
      <p v-else-if="relationship === 'outgoing'" class="profile-card__note">
        {{ t('Заявка в друзья уже отправлена.') }}
      </p>
      <div v-else class="profile-card__actions">
        <template v-if="relationship === 'friend'">
          <Button fill size="sm" variant="primary" :disabled="busy" @click="onMessage?.()">
            <template #icon><MessageSquare v-bind="iconSm" aria-hidden="true" /></template> {{ t('Написать') }}
          </Button>
          <Button fill size="sm" variant="danger-ghost" :disabled="busy" @click="onRemoveFriend?.()">
            <template #icon><UserMinus v-bind="iconSm" aria-hidden="true" /></template> {{ t('Удалить из друзей') }}
          </Button>
        </template>
        <Button
          v-else-if="relationship === 'incoming'"
          fill
          size="sm"
          variant="primary"
          :disabled="busy"
          @click="onAcceptRequest?.()"
        >
          <template #icon><Check v-bind="iconSm" aria-hidden="true" /></template> {{ t('Принять заявку') }}
        </Button>
        <Button v-else fill size="sm" variant="soft" :disabled="busy" @click="onAddFriend?.()">
          <template #icon><UserPlus v-bind="iconSm" aria-hidden="true" /></template> {{ t('Добавить в друзья') }}
        </Button>
      </div>
    </div>
  </div>
</template>
