<script setup lang="ts">
import { Avatar, Button, EmptyState, IconButton, OverlayPresence } from '@voiceroom/ui-kit/components';
import { UserPlus, Users, X } from '@lucide/vue';
import { computed, reactive, ref, shallowRef } from 'vue';
import type { AuthUser } from '@/api/auth';
import type { Friend, IncomingRequest, OutgoingRequest } from '@/api/friends';
import EmojiText from '@/shared/chat/EmojiText.vue';
import { useGradualList } from '@/shared/chat/use-gradual-rows';
import { t } from '@/shared/i18n';
import { displayNameOf } from '@/shared/utils/display-name';
import type { FriendMenuTarget } from '../../model/friend-menu';
import { useLobby } from '../../model/lobby-context';
import AddFriendDialog from '../lobby/AddFriendDialog.vue';
import FriendContextMenu from '../lobby/FriendContextMenu.vue';
import PhoneHeader from './PhoneHeader.vue';
import PhonePersonRow from './PhonePersonRow.vue';

const { user } = defineProps<{ user: AuthUser }>();
const emit = defineEmits<{ toast: [message: string] }>();
const lobby = useLobby();
const adding = ref(false);
const busy = reactive(new Set<string>());
const menu = shallowRef<FriendMenuTarget | null>(null);

const ordered = computed(() => [
  ...lobby.friends.filter((friend) => friend.online),
  ...lobby.friends.filter((friend) => !friend.online)
]);
const shown = useGradualList(() => ordered.value, 12);
const groups = computed(() =>
  [
    { label: t('В сети'), friends: shown.value.filter((friend) => friend.online) },
    { label: t('Не в сети'), friends: shown.value.filter((friend) => !friend.online) }
  ].filter((group) => group.friends.length)
);
const empty = computed(
  () => lobby.loaded && !lobby.friends.length && !lobby.requests.incoming.length && !lobby.requests.outgoing.length
);

function openMenu(anchor: HTMLElement, friend: Friend): void {
  menu.value = { friend, anchor, x: 0, y: 0 };
}

async function run(id: string, action: () => Promise<void>, ok: string): Promise<void> {
  if (busy.has(id)) return;
  busy.add(id);
  try {
    await action();
    emit('toast', ok);
  } catch (error) {
    emit('toast', error instanceof Error && error.message ? error.message : t('Не удалось выполнить действие'));
  } finally {
    busy.delete(id);
  }
}

const avatarOf = ({ user: person }: IncomingRequest | OutgoingRequest) => ({
  name: displayNameOf(person),
  src: person.avatarUrl,
  colorKey: person.avatarColorKey,
  background: person.avatarAccent,
  hat: person.hat
});
</script>

<template>
  <PhoneHeader :title="t('Друзья')">
    <IconButton :label="t('Добавить друга')" :size="44" @click="adding = true">
      <UserPlus aria-hidden="true" />
    </IconButton>
  </PhoneHeader>
  <div class="phone-screen__scroll">
    <section v-if="lobby.requests.incoming.length" :aria-label="t('Заявки')">
      <h2 class="phone-screen__label">{{ t('Заявки') }}</h2>
      <ul class="phone-screen__list">
        <li v-for="request in lobby.requests.incoming" :key="request.id" class="phone-row">
          <Avatar v-bind="avatarOf(request)" :size="44" />
          <span class="phone-row__text">
            <span class="phone-row__title"
              ><span class="phone-row__name"><EmojiText :text="displayNameOf(request.user)" /></span
            ></span>
            <span class="phone-row__caption">@{{ request.user.login }}</span>
          </span>
          <Button
            variant="primary"
            size="lg"
            :disabled="busy.has(request.id)"
            @click="run(request.id, () => lobby.acceptRequest(request.id), t('Заявка принята'))"
            >{{ t('Принять') }}</Button
          >
          <IconButton
            :label="t('Отклонить')"
            :size="44"
            :disabled="busy.has(request.id)"
            @click="run(request.id, () => lobby.declineRequest(request.id), t('Заявка отклонена'))"
            ><X aria-hidden="true"
          /></IconButton>
        </li>
      </ul>
    </section>

    <section v-for="group in groups" :key="group.label" :aria-label="group.label">
      <h2 class="phone-screen__label">{{ group.label }}</h2>
      <ul class="phone-screen__list">
        <li v-for="friend in group.friends" :key="friend.user.id">
          <PhonePersonRow :friend="friend" @open="lobby.openDm(friend.user.id)" @menu="openMenu($event, friend)" />
        </li>
      </ul>
    </section>

    <section v-if="lobby.requests.outgoing.length" :aria-label="t('Исходящие')">
      <h2 class="phone-screen__label">{{ t('Исходящие') }}</h2>
      <ul class="phone-screen__list">
        <li v-for="request in lobby.requests.outgoing" :key="request.id" class="phone-row">
          <Avatar v-bind="avatarOf(request)" :size="44" />
          <span class="phone-row__text">
            <span class="phone-row__title"
              ><span class="phone-row__name"><EmojiText :text="displayNameOf(request.user)" /></span
            ></span>
            <span class="phone-row__caption">{{ t('заявка отправлена · ждём ответа') }}</span>
          </span>
          <Button
            variant="ghost"
            size="lg"
            :disabled="busy.has(request.id)"
            @click="run(request.id, () => lobby.cancelRequest(request.id), t('Заявка отменена'))"
            >{{ t('Отменить') }}</Button
          >
        </li>
      </ul>
    </section>

    <EmptyState v-if="empty" :title="t('Пока никого нет')">
      <template #icon><Users /></template>
      <template #action>
        <Button variant="primary" size="lg" @click="adding = true">{{ t('Добавить друга') }}</Button>
      </template>
    </EmptyState>
  </div>
  <OverlayPresence :show="adding">
    <AddFriendDialog v-if="adding" :login="user.login" @close="adding = false" @toast="emit('toast', $event)" />
  </OverlayPresence>
  <FriendContextMenu v-model="menu" presentation="sheet" @toast="emit('toast', $event)" />
</template>
