<script setup lang="ts">
import { Avatar, Button, Field, Pressable, Spinner, TextField } from '@voiceroom/ui-kit/components';
import { iconSm } from '@voiceroom/ui-kit/icon-defaults';
import { Search } from '@lucide/vue';
import { computed, ref } from 'vue';
import type { PublicUser } from '@/api/friends';
import EmojiText from '@/shared/chat/EmojiText.vue';
import { useGradualList } from '@/shared/chat/use-gradual-rows';
import { t } from '@/shared/i18n';
import { displayNameOf } from '@/shared/utils/display-name';
import { listTime } from '../../model/chat-summary';
import { useLobby } from '../../model/lobby-context';
import { MIN_MESSAGE_QUERY, useMessageSearch } from '../../model/use-message-search';

/** `peer`: only this conversation is searched. */
const { peer = null } = defineProps<{ peer?: { id: string; name: string } | null }>();
const emit = defineEmits<{ close: []; open: [] }>();
const lobby = useLobby();
const query = ref('');
const term = computed(() => query.value.trim());
const { items, nextCursor, loading, failed, more } = useMessageSearch(
  () => query.value,
  () => peer?.id
);

/** Chats first, then friends without one, matched by name or login. */
const people = computed<PublicUser[]>(() => {
  const needle = term.value.replace(/^@/, '').toLocaleLowerCase();
  if (!needle) return [];
  const known = new Map<string, PublicUser>();
  for (const user of [...lobby.conversations.map(({ peer }) => peer), ...lobby.friends.map((friend) => friend.user)]) {
    if (!known.has(user.id)) known.set(user.id, user);
  }
  return [...known.values()].filter((user) =>
    [user.login, user.displayName].some((value) => value.toLocaleLowerCase().includes(needle))
  );
});

const shownPeople = useGradualList(() => people.value, 12);

/** The snippet cut into plain and matching runs; nothing is read as markup. */
function runs(snippet: string): { text: string; match: boolean }[] {
  const escaped = term.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!escaped) return [{ text: snippet, match: false }];
  return snippet
    .split(new RegExp(`(${escaped})`, 'iu'))
    .map((text, index) => ({ text, match: index % 2 === 1 }))
    .filter((run) => run.text);
}

function openPerson(userId: string): void {
  emit('open');
  void lobby.openDm(userId);
}

function openMessage(peerId: string, messageId: string): void {
  emit('open');
  void lobby.openDmAt(peerId, messageId);
}
</script>

<template>
  <header class="phone-screen__header phone-screen__header--search">
    <Field visually-hidden-label class="phone-search__field" :label="t('Поиск')">
      <TextField
        v-model="query"
        type="search"
        size="lg"
        :placeholder="peer ? t('Поиск: {name}', { name: peer.name }) : t('Поиск')"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        maxlength="100"
        autofocus
      >
        <template #leading><Search v-bind="iconSm" aria-hidden="true" /></template>
      </TextField>
    </Field>
    <Button variant="plain" size="lg" @click="emit('close')">{{ t('Отмена') }}</Button>
  </header>

  <div class="phone-screen__scroll">
    <p v-if="!term" class="phone-screen__note">
      {{ peer ? t('Введите слова из переписки.') : t('Введите имя, логин или слова из переписки.') }}
    </p>
    <template v-else>
      <section v-if="!peer" :aria-label="t('Люди и чаты')">
        <h2 class="phone-screen__label">{{ t('Люди и чаты') }}</h2>
        <p v-if="!people.length" class="phone-screen__note">{{ t('Никого с таким именем или логином') }}</p>
        <ul v-else class="phone-screen__list">
          <li v-for="person in shownPeople" :key="person.id">
            <Pressable class="phone-row" display="flex" inset hoverable @click="openPerson(person.id)">
              <Avatar
                :name="displayNameOf(person)"
                :src="person.avatarUrl"
                :color-key="person.avatarColorKey"
                :background="person.avatarAccent"
                :size="48"
              />
              <span class="phone-row__text">
                <span class="phone-row__title"
                  ><span class="phone-row__name"><EmojiText :text="displayNameOf(person)" /></span
                ></span>
                <span class="phone-row__caption">@{{ person.login }}</span>
              </span>
            </Pressable>
          </li>
        </ul>
      </section>

      <section :aria-label="t('Сообщения')" :aria-busy="loading">
        <h2 class="phone-screen__label">{{ t('Сообщения') }}</h2>
        <p v-if="term.length < MIN_MESSAGE_QUERY" class="phone-screen__note">
          {{ t('Введите хотя бы два символа.') }}
        </p>
        <template v-else>
          <ul v-if="items.length" class="phone-screen__list">
            <li v-for="item in items" :key="item.messageId">
              <Pressable
                class="phone-row"
                display="flex"
                inset
                hoverable
                @click="openMessage(item.peer.id, item.messageId)"
              >
                <Avatar
                  :name="displayNameOf(item.peer)"
                  :src="item.peer.avatarUrl"
                  :color-key="item.peer.avatarColorKey"
                  :background="item.peer.avatarAccent"
                  :size="48"
                />
                <span class="phone-row__text">
                  <span class="phone-row__title"
                    ><span class="phone-row__name"><EmojiText :text="displayNameOf(item.peer)" /></span
                  ></span>
                  <span class="phone-row__caption">
                    <template v-if="item.fromMe">{{ t('Вы:') }}&nbsp;</template>
                    <template v-for="(run, index) in runs(item.snippet)" :key="index">
                      <mark v-if="run.match" class="phone-search__match">{{ run.text }}</mark>
                      <template v-else>{{ run.text }}</template>
                    </template>
                  </span>
                </span>
                <time class="phone-row__time" :datetime="new Date(item.createdAt).toISOString()">{{
                  listTime(item.createdAt)
                }}</time>
              </Pressable>
            </li>
          </ul>
          <div v-if="loading" class="phone-screen__state" role="status">
            <Spinner /><span class="phone-screen__hidden">{{ t('Загружаем…') }}</span>
          </div>
          <div v-else-if="failed" class="phone-screen__state">
            <p role="alert">{{ t('Не удалось выполнить поиск') }}</p>
            <Button variant="soft" size="lg" @click="more">{{ t('Повторить') }}</Button>
          </div>
          <p v-else-if="!items.length" class="phone-screen__note">{{ t('Ничего не найдено') }}</p>
          <div v-else-if="nextCursor" class="phone-screen__state">
            <Button variant="soft" size="lg" @click="more">{{ t('Показать ещё') }}</Button>
          </div>
        </template>
      </section>
    </template>
  </div>
</template>
