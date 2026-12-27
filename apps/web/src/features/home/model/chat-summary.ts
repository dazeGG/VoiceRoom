// What a conversation row says, shared by the sidebar's row and the phone's.

import { computed } from 'vue';
import type { ConversationSummary } from '@voiceroom/shared/contracts/messages';
import { useFriendCallStore } from '@/features/friend-call/friend-call.store';
import { formatNumber, getLocale, t } from '@/shared/i18n';
import { useNotificationPreferencesStore } from '@/shared/notifications/preferences.store';
import { displayNameOf } from '@/shared/utils/display-name';

export function useChatMuted(): (chat: ConversationSummary) => boolean {
  const preferences = useNotificationPreferencesStore();
  return (chat) =>
    preferences.notificationPreferences.loaded ? preferences.isPeerNotificationsMuted(chat.peer.id) : chat.muted;
}

/** The time of a list row: the clock today, the weekday this week, a date before that. */
export function listTime(at: number): string {
  const date = new Date(at);
  const now = new Date();
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((today.getTime() - day.getTime()) / 86400000);
  const options: Intl.DateTimeFormatOptions =
    days === 0
      ? { hour: '2-digit', minute: '2-digit' }
      : days > 0 && days < 7
        ? { weekday: 'short' }
        : date.getFullYear() === now.getFullYear()
          ? { day: 'numeric', month: 'short' }
          : { day: 'numeric', month: 'short', year: 'numeric' };
  return new Intl.DateTimeFormat(getLocale(), options).format(date);
}

export function useChatSummary(conversation: () => ConversationSummary) {
  const calls = useFriendCallStore();
  const name = computed(() => displayNameOf(conversation().peer));
  const dateTime = computed(() => new Date(conversation().lastMessage.at).toISOString());
  const time = computed(() => listTime(conversation().lastMessage.at));
  const preview = computed(() => {
    const { lastMessage } = conversation();
    let text = lastMessage.preview;
    if (lastMessage.voice) text = t('Голосовое сообщение');
    else if (lastMessage.fileName) text = t('Файл: {name}', { name: lastMessage.fileName });
    else if (lastMessage.kind === 'call') text = t('Звонок');
    else if (lastMessage.kind === 'attachment') text = t('Вложение');
    return lastMessage.fromMe ? t('Вы: {p0}', { p0: text }) : text;
  });
  /** The last message is a voice message: the row draws a microphone before the words. */
  const voice = computed(() => Boolean(conversation().lastMessage.voice));
  const missedCount = computed(() => calls.missedForPeer(conversation().peer.id)?.count ?? 0);
  const missedLabel = computed(() => {
    const locale = getLocale();
    const category = new Intl.PluralRules(locale).select(missedCount.value);
    const params = { count: formatNumber(missedCount.value) };
    if (category === 'one') return t('{count} пропущенный звонок', params);
    if (locale === 'ru' && category === 'few') return t('{count} пропущенных звонка', params);
    return t('{count} пропущенных звонков', params);
  });
  return { name, dateTime, time, preview, voice, missedCount, missedLabel };
}
