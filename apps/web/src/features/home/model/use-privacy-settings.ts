import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { AccountPrivacy, ContactAudience, ContactKind } from '@voiceroom/shared/contracts/privacy';
import { fetchBlockedUsers, searchPeople, unblockUser, type PublicUser } from '@/api/friends';
import { changePrivacyAllowList, fetchPrivacy, savePrivacy } from '@/api/privacy';
import { getAppRealtime } from '@/api/realtime';
import { t } from '@/shared/i18n';

export function usePrivacySettings() {
  const privacy = ref<AccountPrivacy | null>(null);
  const blocked = ref<PublicUser[] | null>(null);
  const logins = ref<Record<ContactKind, string>>({ messages: '', calls: '' });
  const busy = ref(false);
  const failure = ref('');
  const blockFailure = ref('');
  const pendingBlock = ref('');
  const lifetime = new AbortController();
  let unsubscribe: (() => void) | undefined;
  let updates = 0;

  const groups = computed(
    () =>
      [
        { kind: 'messages', key: 'messagesFrom', label: t('Писать мне') },
        { kind: 'calls', key: 'callsFrom', label: t('Звонить мне') }
      ] as const
  );
  // What the selected audience allows.
  const audienceHints = computed<Record<ContactKind, Record<ContactAudience, string>>>(() => ({
    messages: {
      everyone: t('Любой аккаунт VoiceRoom может начать с вами чат.'),
      friends: t('Писать могут только ваши друзья.'),
      selected: t('Писать могут только аккаунты из списка, друзья тоже, только если их добавить.')
    },
    calls: {
      everyone: t('Позвонить вам может любой аккаунт VoiceRoom.'),
      friends: t('Звонить могут только ваши друзья.'),
      selected: t('Звонить могут только аккаунты из списка, друзья тоже, только если их добавить.')
    }
  }));
  const options = computed(
    () =>
      [
        { value: 'everyone', label: t('Все') },
        { value: 'friends', label: t('Только друзья') },
        { value: 'selected', label: t('Выбранные') }
      ] satisfies { value: ContactAudience; label: string }[]
  );

  function errorText(error: unknown, fallback: string): string {
    return error instanceof Error ? error.message : fallback;
  }

  onMounted(() => {
    unsubscribe = getAppRealtime().subscribe((event) => {
      if (event.type !== 'account.privacy.updated') return;
      updates += 1;
      privacy.value = event.payload.privacy;
    });
    void fetchPrivacy(lifetime.signal)
      .then((value) => {
        if (!updates) privacy.value = value;
      })
      .catch((error: unknown) => {
        if (!lifetime.signal.aborted && !updates)
          failure.value = errorText(error, t('Не удалось загрузить настройки конфиденциальности'));
      });
    void fetchBlockedUsers()
      .then((users) => (blocked.value = users))
      .catch((error: unknown) => {
        blockFailure.value = errorText(error, t('Не удалось загрузить блокировки'));
      });
  });

  onBeforeUnmount(() => {
    lifetime.abort();
    unsubscribe?.();
  });

  async function change(action: () => Promise<AccountPrivacy>): Promise<boolean> {
    if (busy.value) return false;
    const knownUpdates = updates;
    busy.value = true;
    failure.value = '';
    try {
      const next = await action();
      if (knownUpdates === updates) privacy.value = next;
      return true;
    } catch (error) {
      failure.value = errorText(error, t('Не удалось сохранить настройки конфиденциальности'));
      return false;
    } finally {
      busy.value = false;
    }
  }

  function updateAudience(key: 'messagesFrom' | 'callsFrom', value: ContactAudience): void {
    if (!privacy.value || privacy.value[key] === value) return;
    const { messagesFrom, callsFrom } = privacy.value;
    void change(() => savePrivacy({ messagesFrom, callsFrom, [key]: value }));
  }

  async function add(kind: ContactKind): Promise<void> {
    const login = logins.value[kind].trim().replace(/^@/, '').toLowerCase();
    if (!login) return;
    const saved = await change(async () => {
      const results = await searchPeople(login, lifetime.signal);
      const match = results.find(({ user }) => user.login.toLowerCase() === login);
      if (!match) throw new Error(t('Пользователь с таким логином не найден'));
      return changePrivacyAllowList(kind, match.user.id, true);
    });
    if (saved) logins.value[kind] = '';
  }

  async function unblock(userId: string): Promise<void> {
    if (pendingBlock.value) return;
    pendingBlock.value = userId;
    blockFailure.value = '';
    try {
      await unblockUser(userId);
      blocked.value = blocked.value?.filter((user) => user.id !== userId) ?? [];
    } catch (error) {
      blockFailure.value = errorText(error, t('Не удалось разблокировать'));
    } finally {
      pendingBlock.value = '';
    }
  }

  function remove(kind: ContactKind, id: string): void {
    void change(() => changePrivacyAllowList(kind, id, false));
  }
  return {
    privacy,
    blocked,
    logins,
    busy,
    failure,
    blockFailure,
    pendingBlock,
    groups,
    audienceHints,
    options,
    updateAudience,
    add,
    remove,
    unblock
  };
}
