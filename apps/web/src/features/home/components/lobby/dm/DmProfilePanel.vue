<script setup lang="ts">
import { Avatar, Button, Disclosure, IconButton, ListItem } from '@voiceroom/ui-kit/components';
import { iconMd } from '@voiceroom/ui-kit/icon-defaults';
import { Ban, Bell, BellOff, Flag, Phone, UserMinus, X } from '@lucide/vue';
import { computed, onMounted, ref } from 'vue';
import type { PairSummary } from '@voiceroom/shared/contracts/social';
import { fetchPairSummary, type PublicUser } from '@/api/friends';
import CallEntryIcon from '@/features/friend-call/CallEntryIcon.vue';
import { useCallEntry } from '@/features/friend-call/use-call-entry';
import EmojiText from '@/shared/chat/EmojiText.vue';
import ReportMessageDialog from '@/shared/chat/ReportMessageDialog.vue';
import { formatNumber, getLocale, t } from '@/shared/i18n';
import { createLogger, errorContext } from '@/shared/log';
import { useNotificationPreferencesStore } from '@/shared/notifications/preferences.store';
import { displayNameOf } from '@/shared/utils/display-name';
import { useLobby } from '../../../model/lobby-context';
import BlockContactDialog from '../BlockContactDialog.vue';

// A person's profile beside your chat with them: who they are, the call and notification switches,
// what the two of you share, and the actions that end the contact at the very bottom.
const { peer, online, isFriend } = defineProps<{ peer: PublicUser; online: boolean; isFriend: boolean }>();
const emit = defineEmits<{ toast: [message: string] }>();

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
</script>

<template>
  <aside class="dm-profile" :aria-label="t('Профиль {name}', { name: displayNameOf(peer) })">
    <div class="dm-profile__cover" :style="{ '--profile-cover-accent': peer.avatarAccent || undefined }">
      <IconButton class="dm-profile__close" :label="t('Закрыть')" :size="32" @click="lobby.closeProfile">
        <X aria-hidden="true" />
      </IconButton>
    </div>
    <div class="dm-profile__body">
      <div class="dm-profile__who">
        <Avatar
          :name="displayNameOf(peer)"
          :src="peer.avatarUrl"
          :color-key="peer.avatarColorKey"
          :background="peer.avatarAccent || undefined"
          :size="80"
          ring="var(--vr-surface)"
        />
        <div class="dm-profile__name"><EmojiText :text="displayNameOf(peer)" /></div>
        <div class="dm-profile__handle">@{{ peer.login }}</div>
      </div>

      <div class="dm-profile__actions">
        <template v-if="call.visible">
          <!-- A 1:1 call lives in this chat, so while you are in it the row only says so. -->
          <p v-if="call.mode === 'return'" class="dm-profile__in-call" role="status">
            <Phone v-bind="iconMd" aria-hidden="true" />
            <span>{{ call.connectedCaption || t('В звонке') }}</span>
          </p>
          <template v-else>
            <Button variant="ghost" fill class="dm-profile__action" :disabled="call.disabled" @click="void call.open()">
              <template #icon><CallEntryIcon :mode="call.mode" /></template>
              {{ call.label }}
            </Button>
            <p v-if="call.description" class="dm-profile__hint">{{ call.description }}</p>
          </template>
        </template>
        <Button variant="ghost" fill class="dm-profile__action" :disabled="muteSaving" @click="toggleMute">
          <template #icon>
            <BellOff v-if="muted" v-bind="iconMd" aria-hidden="true" />
            <Bell v-else v-bind="iconMd" aria-hidden="true" />
          </template>
          {{ muted ? t('Включить уведомления') : t('Выключить уведомления') }}
        </Button>
      </div>

      <section v-if="friendship || callTiles.length" class="dm-profile__together" :aria-label="t('Вы вдвоём')">
        <h3 class="dm-profile__label">{{ t('Вы вдвоём') }}</h3>
        <div v-if="friendship" class="dm-profile__friendship">
          <strong>{{ friendship.title }}</strong>
          <span>{{ friendship.since }}</span>
        </div>
        <dl v-if="callTiles.length" class="dm-profile__tiles">
          <div v-for="tile in callTiles" :key="tile.label" class="dm-profile__tile">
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
              :avatar="{ name: room.name, src: room.avatarUrl }"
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
                background: friend.avatarAccent || undefined
              }"
              @activate="void lobby.openDm(friend.id)"
            />
          </li>
        </ul>
        <p v-if="moreFriends > 0" class="dm-profile__hint">{{ t('и ещё {count}', { count: moreFriends }) }}</p>
      </Disclosure>

      <div class="dm-profile__danger">
        <Button
          v-if="isFriend"
          variant="danger-ghost"
          fill
          class="dm-profile__action"
          @click="void lobby.removeFriend(peer.id)"
        >
          <template #icon><UserMinus v-bind="iconMd" aria-hidden="true" /></template>
          {{ t('Удалить из друзей') }}
        </Button>
        <Button variant="danger-ghost" fill class="dm-profile__action" @click="blocking = true">
          <template #icon><Ban v-bind="iconMd" aria-hidden="true" /></template>
          {{ t('Заблокировать') }}
        </Button>
        <Button variant="danger-ghost" fill class="dm-profile__action" @click="reporting = true">
          <template #icon><Flag v-bind="iconMd" aria-hidden="true" /></template>
          {{ t('Пожаловаться') }}
        </Button>
      </div>
    </div>
    <BlockContactDialog v-if="blocking" :user="peer" @close="blocking = false" @confirm="confirmBlock" />
    <ReportMessageDialog
      v-if="reporting"
      :target="{ kind: 'user', userId: peer.id }"
      @close="reporting = false"
      @reported="emit('toast', $event)"
    />
  </aside>
</template>
