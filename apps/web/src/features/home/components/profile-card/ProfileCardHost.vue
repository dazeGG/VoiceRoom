<script setup lang="ts">
// Binds the presentational ProfileCard to the account's social graph and the
// shared open/close store. The lobby mounts it, inside the context that
// provides that graph; without one every person is a stranger.
import { t } from '@/shared/i18n';
import { computed, ref } from 'vue';
import { useProfileCardUiStore } from '@/entities/profile-card/profile-card-ui.store';
import { useSessionStore } from '@/features/auth/session.store';
import { useRoomSocial } from '@/features/room/social';
import { ProfileCard, type ProfileCardRelationship } from '@/shared/components/profile-card';
import { HoverCard } from '@voiceroom/ui-kit/components';

const emit = defineEmits<{ toast: [message: string] }>();

const social = useRoomSocial();
const session = useSessionStore();
const cardUi = useProfileCardUiStore();
const { profileCardUi } = cardUi;

const busy = ref(false);

const friend = computed(() => social.friends().find((entry) => entry.user.id === profileCardUi.person?.userId));
const person = computed(() => {
  const current = profileCardUi.person;
  const account = session.user?.id === current?.userId ? session.user : friend.value?.user;
  return current && { ...current, createdAt: current.createdAt ?? account?.createdAt ?? null };
});
const anchor = computed(() =>
  profileCardUi.restoreFocus
    ? profileCardUi.restoreFocus
    : {
        getBoundingClientRect: () => new DOMRect(profileCardUi.x, profileCardUi.y, 0, 0)
      }
);
const relationship = computed<ProfileCardRelationship>(() => {
  const current = person.value;
  if (current?.userId && current.userId === session.user?.id) return 'self';
  return current?.userId ? social.relationship(current.userId) : 'unavailable';
});
const friendsSince = computed(() => friend.value?.friendsSince ?? null);

// Every action closes the card first: the result shows up in the list or the
// DM view behind it, and leaving a stale card open would contradict it.
async function run(action: () => Promise<void>, failure: string): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  cardUi.closeProfileCard(false);
  try {
    await action();
  } catch (error) {
    emit('toast', error instanceof Error && error.message ? error.message : failure);
  } finally {
    busy.value = false;
  }
}

function message(): void {
  const userId = person.value?.userId;
  if (!userId) return;
  void run(async () => {
    social.showFriends();
    await social.openDm(userId);
  }, t('Не удалось открыть личные сообщения'));
}

function addFriend(): void {
  const userId = person.value?.userId;
  if (!userId) return;
  void run(async () => {
    const result = await social.addFriend(userId);
    emit('toast', result.status === 'accepted' ? t('Теперь вы друзья') : t('Заявка в друзья отправлена'));
  }, t('Не удалось отправить заявку в друзья'));
}

function acceptRequest(): void {
  const userId = person.value?.userId;
  if (!userId) return;
  void run(async () => {
    await social.acceptRequest(userId);
    emit('toast', t('Заявка принята'));
  }, t('Не удалось принять заявку'));
}

function dropFriend(): void {
  const userId = person.value?.userId;
  if (!userId) return;
  const name = person.value?.name ?? t('Пользователь');
  void run(async () => {
    await social.removeFriend(userId);
    emit('toast', t('{p0} удалён из друзей', { p0: name }));
  }, t('Не удалось удалить друга'));
}
</script>

<template>
  <HoverCard
    v-if="person"
    :open="profileCardUi.open"
    :anchor="anchor"
    :pinned="!profileCardUi.preview"
    :side="profileCardUi.restoreFocus ? 'right' : 'bottom'"
    :aria-label="t('Профиль {p0}', { p0: person.name })"
    @pointerenter="cardUi.keepProfilePreview"
    @pointerleave="cardUi.schedulePreviewClose"
    @escape="cardUi.closeProfileCard(!profileCardUi.preview)"
    @update:open="(value: boolean) => !value && cardUi.closeProfileCard(false)"
  >
    <ProfileCard
      :person="person"
      :relationship="relationship"
      :friends-since="friendsSince"
      :busy="busy"
      :on-message="message"
      :on-add-friend="addFriend"
      :on-accept-request="acceptRequest"
      :on-remove-friend="dropFriend"
    />
  </HoverCard>
</template>
