<script setup lang="ts">
import { Avatar, Button, Disclosure, IconButton, ListItem, OverlayPresence } from '@voiceroom/ui-kit/components';
import { getAvatarColor } from '@voiceroom/ui-kit/avatar-colors';
import { iconMd } from '@voiceroom/ui-kit/icon-defaults';
import { Ban, Bell, BellOff, Flag, Phone, Search, Trash2, UserMinus, UserPlus, X } from '@lucide/vue';
import { computed, onMounted, ref } from 'vue';
import type { PairSummary } from '@voiceroom/shared/contracts/social';
import { fetchPairSummary, type PublicUser } from '@/api/friends';
import CallEntryIcon from '@/features/friend-call/CallEntryIcon.vue';
import { useCallEntry } from '@/features/friend-call/use-call-entry';
import EmojiText from '@/shared/chat/EmojiText.vue';
import ReportMessageDialog from '@/shared/chat/ReportMessageDialog.vue';
import { formatNumber, getLocale, t } from '@/shared/i18n';
import { isNewYearSeason } from '@/shared/season/new-year';
import { cardHat } from '@/shared/season/profile-hat';
import { createLogger, errorContext } from '@/shared/log';
import { useNotificationPreferencesStore } from '@/shared/notifications/preferences.store';
import { displayNameOf } from '@/shared/utils/display-name';
import { useLobby } from '../../../model/lobby-context';
import BlockContactDialog from '../BlockContactDialog.vue';
import DeleteConversationDialog from '../DeleteConversationDialog.vue';
import DmProfilePhotos from './DmProfilePhotos.vue';

// A person's profile beside your chat with them: who they are, the call and notification switches,
// what the two of you share, and the actions that end the contact at the very bottom.
// On a phone it is a sheet: the actions in a row, then the chat's photos.
const { peer, online, isFriend, sheet } = defineProps<{
  peer: PublicUser;
  online: boolean;
  isFriend: boolean;
  sheet: boolean;
}>();
const emit = defineEmits<{
  close: [];
  toast: [message: string];
  search: [];
  openMessage: [messageId: string];
}>();

const lobby = useLobby();
const log = createLogger('dm-profile');
const call = useCallEntry(
  () => peer.id,
  () => online
);
const preferences = useNotificationPreferencesStore();
const muteSaving = ref(false);
const muted = computed(() => preferences.isPeerNotificationsMuted(peer.id));
const together = ref<PairSummary | null>(null);
const blocking = ref(false);
const reporting = ref(false);
const deleting = ref(false);
// The cover takes the person's own colour: the accent they picked, else their avatar colour.
const coverColor = computed(() => peer.avatarAccent || getAvatarColor(peer.avatarColorKey).background);

onMounted(() => {
  fetchPairSummary(peer.id)
    .then((summary) => (together.value = summary))
    .catch((error: unknown) => log.warn('pair summary was not loaded', errorContext(error)));
});

async function toggleMute(): Promise<void> {
  if (muteSaving.value) return;
  muteSaving.value = true;
  try {
    await preferences.updatePeerNotificationsMuted(peer.id, !muted.value);
  } finally {
    muteSaving.value = false;
  }
}

function pluralOf(count: number): 'one' | 'few' | 'many' {
  const category = new Intl.PluralRules(getLocale()).select(count);
  if (category === 'one') return 'one';
  return getLocale() === 'ru' && category === 'few' ? 'few' : 'many';
}

function membersLabel(count: number): string {
  const params = { count: formatNumber(count) };
  const form = pluralOf(count);
  if (form === 'one') return t('{count} участник', params);
  return form === 'few' ? t('{count} участника', params) : t('{count} участников', params);
}

function friendsForLabel(days: number): string {
  const params = { count: formatNumber(days) };
  const form = pluralOf(days);
  if (form === 'one') return t('Дружите {count} день', params);
  return form === 'few' ? t('Дружите {count} дня', params) : t('Дружите {count} дней', params);
}

const friendship = computed(() => {
  const since = together.value?.friendsSince;
  if (!since) return null;
  const days = Math.max(1, Math.floor((Date.now() - since) / 86_400_000));
  return {
    title: friendsForLabel(days),
    since: t('с {date}', {
      date: new Intl.DateTimeFormat(getLocale(), { day: 'numeric', month: 'long', year: 'numeric' }).format(since)
    })
  };
});

function duration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return t('меньше минуты');
  if (minutes < 60) return t('{minutes} мин', { minutes });
  const hours = Math.floor(minutes / 60);
  return minutes % 60 === 0 || hours >= 10
    ? t('{hours} ч', { hours })
    : t('{hours} ч {minutes} мин', { hours, minutes: minutes % 60 });
}

const callTiles = computed(() =>
  together.value && together.value.callMs > 0
    ? [
        { value: duration(together.value.callMs), label: t('вместе в звонках') },
        { value: duration(together.value.longestCallMs), label: t('самый долгий созвон') }
      ]
    : []
);

const moreFriends = computed(() =>
  together.value ? together.value.mutualFriendCount - together.value.mutualFriends.length : 0
);

function confirmBlock(deleteConversation: boolean): void {
  blocking.value = false;
  void lobby.blockUser(peer.id, deleteConversation);
}

function confirmDelete(): void {
  deleting.value = false;
  lobby.deleteConversation(peer.id).catch(() => emit('toast', t('Не удалось удалить переписку')));
}

function addFriend(): void {
  lobby
    .addFriendByUserId(peer.id)
    .then(() => emit('toast', t('Заявка в друзья отправлена')))
    .catch(() => emit('toast', t('Не удалось отправить заявку')));
}
</script>

<template>
  <aside
    class="dm-profile"
    :class="{ 'dm-profile--sheet': sheet }"
    :aria-label="t('Профиль {name}', { name: displayNameOf(peer) })"
  >
    <div class="dm-profile__cover" :style="{ '--profile-cover-accent': coverColor }">
      <IconButton
        class="dm-profile__close"
        :label="t('Закрыть')"
        :tooltip="!sheet"
        :size="sheet ? 44 : 32"
        @click="emit('close')"
      >
        <X aria-hidden="true" />
      </IconButton>
    </div>
    <div class="dm-profile__body">
      <div class="dm-profile__who">
        <span class="dm-profile__avatar">
          <Avatar
            :name="displayNameOf(peer)"
            :src="peer.avatarUrl"
            :color-key="peer.avatarColorKey"
            :background="peer.avatarAccent || undefined"
            :hat="cardHat(peer)"
            :hat-motion="isNewYearSeason() ? 'loop' : 'still'"
            :size="sheet ? 88 : 80"
          />
        </span>
        <div class="dm-profile__name"><EmojiText :text="displayNameOf(peer)" /></div>
        <div class="dm-profile__handle">@{{ peer.login }}</div>
      </div>

      <div v-if="sheet" class="dm-profile__quick">
        <Button
          v-if="call.visible"
          variant="outline"
          layout="tile"
          fill
          :hint="call.description"
          :disabled="call.disabled"
          @click="void call.open()"
        >
          <template #icon><CallEntryIcon :mode="call.mode" /></template>
          {{ call.label }}
        </Button>
        <Button variant="outline" layout="tile" fill :disabled="muteSaving" :aria-pressed="muted" @click="toggleMute">
          <template #icon>
            <BellOff v-if="muted" v-bind="iconMd" aria-hidden="true" />
            <Bell v-else v-bind="iconMd" aria-hidden="true" />
          </template>
          {{ t('Без звука') }}
        </Button>
        <Button variant="outline" layout="tile" fill @click="emit('search')">
          <template #icon><Search v-bind="iconMd" aria-hidden="true" /></template>
          {{ t('Найти') }}
        </Button>
      </div>
      <Button v-if="sheet && !isFriend" variant="ghost" layout="start" fill @click="addFriend">
        <template #icon><UserPlus v-bind="iconMd" aria-hidden="true" /></template>
        {{ t('Добавить в друзья') }}
      </Button>
      <DmProfilePhotos v-if="sheet" :peer-id="peer.id" @open="(messageId: string) => emit('openMessage', messageId)" />

      <div v-if="!sheet" class="dm-profile__actions">
        <template v-if="call.visible">
          <!-- A 1:1 call lives in this chat, so while you are in it the row only says so. -->
          <p v-if="call.mode === 'return'" class="dm-profile__in-call" role="status">
            <Phone v-bind="iconMd" aria-hidden="true" />
            <span>{{ call.connectedCaption || t('В звонке') }}</span>
          </p>
          <Button
            v-else
            variant="ghost"
            layout="start"
            fill
            :hint="call.description"
            :disabled="call.disabled"
            @click="void call.open()"
          >
            <template #icon><CallEntryIcon :mode="call.mode" /></template>
            {{ call.label }}
          </Button>
        </template>
        <Button v-if="!isFriend" variant="ghost" layout="start" fill @click="addFriend">
          <template #icon><UserPlus v-bind="iconMd" aria-hidden="true" /></template>
          {{ t('Добавить в друзья') }}
        </Button>
        <Button variant="ghost" layout="start" fill :disabled="muteSaving" @click="toggleMute">
          <template #icon>
            <BellOff v-if="muted" v-bind="iconMd" aria-hidden="true" />
            <Bell v-else v-bind="iconMd" aria-hidden="true" />
          </template>
          {{ muted ? t('Включить уведомления') : t('Выключить уведомления') }}
        </Button>
      </div>

      <section
        v-if="!sheet && (friendship || callTiles.length)"
        class="dm-profile__together"
        :aria-label="t('Вы вдвоём')"
      >
        <h3 class="dm-profile__label">{{ t('Вы вдвоём') }}</h3>
        <div v-if="friendship" class="dm-profile__friendship">
          <strong>{{ friendship.title }}</strong>
          <span>{{ friendship.since }}</span>
        </div>
        <dl v-if="callTiles.length" class="dm-profile__facts">
          <div v-for="tile in callTiles" :key="tile.label" class="dm-profile__fact">
            <dt>{{ tile.label }}</dt>
            <dd>{{ tile.value }}</dd>
          </div>
        </dl>
      </section>

      <Disclosure v-if="together?.sharedRooms.length" :title="t('Общие комнаты')" :count="together.sharedRooms.length">
        <ul class="dm-profile__list">
          <li v-for="room in together.sharedRooms" :key="room.roomId">
            <ListItem
              :text="room.name"
              :caption="membersLabel(room.members)"
              :avatar="{ name: room.name, src: room.avatarUrl, shape: 'squircle' }"
            />
          </li>
        </ul>
      </Disclosure>

      <Disclosure v-if="together?.mutualFriendCount" :title="t('Общие друзья')" :count="together.mutualFriendCount">
        <ul class="dm-profile__list">
          <li v-for="friend in together.mutualFriends" :key="friend.id">
            <ListItem
              interactive
              :text="displayNameOf(friend)"
              :caption="'@' + friend.login"
              :avatar="{
                name: displayNameOf(friend),
                src: friend.avatarUrl,
                colorKey: friend.avatarColorKey,
                background: friend.avatarAccent || undefined,
                hat: friend.hat
              }"
              @activate="void lobby.openDm(friend.id)"
            />
          </li>
        </ul>
        <p v-if="moreFriends > 0" class="dm-profile__hint">{{ t('и ещё {count}', { count: moreFriends }) }}</p>
      </Disclosure>

      <div class="dm-profile__danger">
        <Button variant="danger-ghost" layout="start" fill @click="deleting = true">
          <template #icon><Trash2 v-bind="iconMd" aria-hidden="true" /></template>
          {{ t('Удалить переписку') }}
        </Button>
        <Button v-if="isFriend" variant="danger-ghost" layout="start" fill @click="void lobby.removeFriend(peer.id)">
          <template #icon><UserMinus v-bind="iconMd" aria-hidden="true" /></template>
          {{ t('Удалить из друзей') }}
        </Button>
        <Button variant="danger-ghost" layout="start" fill @click="blocking = true">
          <template #icon><Ban v-bind="iconMd" aria-hidden="true" /></template>
          {{ t('Заблокировать') }}
        </Button>
        <Button variant="danger-ghost" layout="start" fill @click="reporting = true">
          <template #icon><Flag v-bind="iconMd" aria-hidden="true" /></template>
          {{ t('Пожаловаться') }}
        </Button>
      </div>
    </div>
    <OverlayPresence :show="blocking">
      <BlockContactDialog v-if="blocking" :user="peer" @close="blocking = false" @confirm="confirmBlock" />
    </OverlayPresence>
    <OverlayPresence :show="deleting">
      <DeleteConversationDialog
        v-if="deleting"
        :login="peer.login"
        @close="deleting = false"
        @confirm="confirmDelete"
      />
    </OverlayPresence>
    <OverlayPresence :show="Boolean(reporting)">
      <ReportMessageDialog
        v-if="reporting"
        :target="{ kind: 'user', userId: peer.id }"
        @close="reporting = false"
        @reported="emit('toast', $event)"
      />
    </OverlayPresence>
  </aside>
</template>
