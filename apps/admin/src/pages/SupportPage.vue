<script setup lang="ts">
import { Check } from '@lucide/vue';
import { AccountBadge as OfficialMark, Field, FileAttachment, Textarea } from '@voiceroom/ui-kit/components';
import { computed, ref, useId, useTemplateRef, watch } from 'vue';
import {
  SUPPORT_TEXT_MAX_LENGTH,
  type SupportMessage,
  type SupportNote,
  type SupportStatus,
  type SupportThread,
  type SupportThreadList,
  type SupportThreadSummary
} from '@voiceroom/shared/contracts/support';
import { ApiError } from '../api/client.ts';
import {
  fetchSupportThread,
  fetchSupportThreads,
  markSupportRead,
  noteSupport,
  replySupport,
  resolveSupport,
  setSupportRTester
} from '../api/support.ts';
import { formatDateTime } from '../format.ts';
import { useRefreshStatus } from '../frame.ts';
import Notice from '../Notice.vue';
import { Avatar, Button, Callout, EmptyState, ListItem, Pill, SegmentControl } from '../ui';
import Dialog from '../ui/Dialog.vue';
import { useAdminResource } from '../use-admin-resource.ts';

const REFRESH_MS = 60_000;

type Mode = 'reply' | 'note';
type Entry =
  | { kind: 'message'; key: string; at: number; message: SupportMessage }
  | { kind: 'note'; key: string; at: number; note: SupportNote };

const emit = defineEmits<{ unread: [count: number]; openAccount: [accountId: string] }>();
const id = useId();
const status = ref<SupportStatus>('open');
const selected = ref<string | null>(null);

const {
  data: list,
  failure,
  busy: loading,
  loadedAt,
  reload,
  update: updateList
} = useAdminResource(() => fetchSupportThreads(status.value), [status], {
  failureText: 'Не удалось загрузить обращения',
  refreshMs: REFRESH_MS
});
const threads = computed(() => list.value?.threads ?? []);

function emptyList(): SupportThreadList {
  return { ok: true, threads: [], counts: { open: 0, resolved: 0 }, openUnread: 0 };
}

// Marking read: once when a staff member opens a conversation, and again when
// a refresh of the open conversation brings a new message from the person,
// both only while the page is in front of them.
let pendingRead: string | null = null;
const readThrough = new Map<string, number>();

const newestFromPerson = (shown: SupportThread) =>
  Math.max(-1, ...shown.messages.filter((message) => message.fromPerson).map((message) => message.createdAt ?? 0));

async function markSeen(shown: SupportThread): Promise<void> {
  const userId = shown.person.id;
  if (selected.value !== userId || document.visibilityState !== 'visible') return;
  const newest = newestFromPerson(shown);
  if (pendingRead !== userId && newest <= (readThrough.get(userId) ?? Number.NEGATIVE_INFINITY)) return;
  pendingRead = null;
  readThrough.set(userId, newest);
  try {
    const openUnread = await markSupportRead(userId);
    updateList((current) => {
      const base = current ?? emptyList();
      return {
        ...base,
        threads: base.threads.map((thread) => (thread.person.id === userId ? { ...thread, unread: false } : thread)),
        openUnread
      };
    });
  } catch {
    // Still unread on the server: the next refresh or open tries again.
    readThrough.delete(userId);
  }
}

const {
  data: loadedThread,
  busy: loadingThread,
  failure: threadFailure,
  reload: reloadThread,
  update: updateThread
} = useAdminResource(
  async () => {
    const userId = selected.value;
    if (!userId) return null;
    const shown = await fetchSupportThread(userId);
    void markSeen(shown);
    return shown;
  },
  [selected],
  { failureText: 'Не удалось загрузить переписку', refreshMs: REFRESH_MS }
);
const thread = computed(() => (loadedThread.value?.person.id === selected.value ? loadedThread.value : null));
useRefreshStatus(() => ({ at: loadedAt.value, everyMs: REFRESH_MS, busy: loading.value, reload }));

watch(
  () => list.value?.openUnread,
  (count) => {
    if (count !== undefined) emit('unread', count);
  }
);

/** A staff member opens a conversation: it is loaded afresh and then marked read. */
function choose(userId: string): void {
  pendingRead = userId;
  if (selected.value === userId) {
    scrollToNewest();
    reloadThread();
  } else {
    selected.value = userId;
  }
}

const segments = computed(() => [
  { value: 'open' as const, label: 'Открытые', count: list.value?.counts.open ?? 0 },
  { value: 'resolved' as const, label: 'Решённые', count: list.value?.counts.resolved ?? 0 }
]);

function chooseStatus(next: SupportStatus): void {
  if (next === status.value) return;
  status.value = next;
  selected.value = null;
}

const timeline = computed<Entry[]>(() => {
  const current = thread.value;
  if (!current) return [];
  const entries: Entry[] = [
    ...current.messages.map((message) => ({
      kind: 'message' as const,
      key: 'm:' + message.id,
      at: message.createdAt ?? 0,
      message
    })),
    ...current.notes.map((note) => ({ kind: 'note' as const, key: 'n:' + note.id, at: note.createdAt, note }))
  ];
  return entries.sort((a, b) => a.at - b.at);
});

const history = useTemplateRef<HTMLElement>('history');
const timelineElement = useTemplateRef<HTMLOListElement>('timeline');
let atNewest = true;

function scrollToNewest(): void {
  const element = history.value;
  if (!element) return;
  element.scrollTop = element.scrollHeight;
  atNewest = true;
}

function trackHistoryScroll(): void {
  const element = history.value;
  if (element) atNewest = element.scrollHeight - element.scrollTop - element.clientHeight <= 1;
}

watch([history, () => timeline.value.length, () => timeline.value.at(-1)?.key], scrollToNewest, { flush: 'post' });
watch([history, timelineElement], ([viewport, entries], _, onCleanup) => {
  if (!viewport || !entries || typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(() => {
    if (atNewest) scrollToNewest();
  });
  observer.observe(viewport);
  observer.observe(entries);
  onCleanup(() => observer.disconnect());
});

const mode = ref<Mode>('reply');
const draft = ref('');
const sending = ref(false);
const resolving = ref(false);
const error = ref('');
watch(selected, () => {
  draft.value = '';
  mode.value = 'reply';
  error.value = '';
});
// Why VoiceRoom cannot answer here; notes stay open either way.
const closedReason = computed(() => {
  const current = thread.value;
  if (!current) return null;
  if (current.personState === 'deleted') return 'Аккаунт удалён';
  if (current.personState === 'blocked') return 'Аккаунт заблокирован';
  return null;
});
const replyClosed = computed(() => Boolean(thread.value?.conversationDeleted || closedReason.value));
const activeMode = computed<Mode>(() => (replyClosed.value ? 'note' : mode.value));
const modes = computed(() => [
  { value: 'reply' as const, label: 'Ответ от VoiceRoom', disabled: replyClosed.value },
  { value: 'note' as const, label: 'Заметка для команды' }
]);
const placeholder = computed(() =>
  activeMode.value === 'note'
    ? 'Заметка видна только команде…'
    : `Ответить ${thread.value?.person.displayName ?? ''} от имени VoiceRoom…`
);

function chooseMode(next: Mode): void {
  mode.value = next;
  error.value = '';
}

const failureText = (cause: unknown, fallback: string) =>
  cause instanceof Error && cause.message ? cause.message : fallback;

function withThread(userId: string, change: (current: SupportThread) => SupportThread): void {
  const current = thread.value;
  if (current?.person.id === userId) updateThread(() => change(current));
}

// One key per answer: a retry after a lost response repeats it, so the person gets it once.
let pendingReply: { userId: string; text: string; key: string } | null = null;

function replyKey(userId: string, text: string): string {
  if (pendingReply?.userId !== userId || pendingReply.text !== text)
    pendingReply = { userId, text, key: crypto.randomUUID() };
  return pendingReply.key;
}

async function send(): Promise<void> {
  const current = thread.value;
  const text = draft.value.trim();
  if (!current || !text || sending.value) return;
  const userId = current.person.id;
  sending.value = true;
  error.value = '';
  try {
    if (activeMode.value === 'reply') {
      const message = await replySupport(userId, text, replyKey(userId, text));
      pendingReply = null;
      withThread(userId, (value) => ({ ...value, messages: [...value.messages, message] }));
      reload();
    } else {
      const note = await noteSupport(userId, text);
      withThread(userId, (value) => ({ ...value, notes: [...value.notes, note] }));
    }
    if (selected.value === userId) draft.value = '';
  } catch (cause) {
    if (selected.value === userId) error.value = failureText(cause, 'Не удалось отправить');
  } finally {
    sending.value = false;
  }
}

const changingRTester = ref(false);
const confirmRRemoval = ref<string | null>(null);
watch(selected, () => {
  confirmRRemoval.value = null;
});

async function changeRTester(accepted: boolean): Promise<void> {
  const current = thread.value;
  if (!current || changingRTester.value) return;
  const userId = current.person.id;
  confirmRRemoval.value = null;
  changingRTester.value = true;
  error.value = '';
  try {
    const { rTester, message } = await setSupportRTester(userId, accepted);
    withThread(userId, (value) => ({
      ...value,
      rTester,
      messages:
        message && !value.messages.some((item) => item.id === message.id)
          ? [...value.messages, message]
          : value.messages
    }));
    if (accepted && message === null && selected.value === userId) reloadThread();
    reload();
  } catch (cause) {
    if (selected.value === userId) {
      error.value = failureText(cause, accepted ? 'Не удалось принять в тест' : 'Не удалось убрать из теста');
      reloadThread();
    }
  } finally {
    changingRTester.value = false;
  }
}

async function resolve(): Promise<void> {
  const current = thread.value;
  if (!current || resolving.value) return;
  const userId = current.person.id;
  resolving.value = true;
  error.value = '';
  try {
    await resolveSupport(userId);
    if (selected.value === userId) selected.value = null;
    reload();
  } catch (cause) {
    if (selected.value !== userId) return;
    error.value = failureText(cause, 'Не удалось отметить решённым');
    // The person wrote meanwhile: show it, and the refresh marks it read.
    if (cause instanceof ApiError && cause.code === 'support_thread_changed') reloadThread();
  } finally {
    resolving.value = false;
  }
}

const formatWhen = (value: number | null) => (value ? formatDateTime(value) : '');

function preview(summary: SupportThreadSummary): string {
  const last = summary.lastMessage;
  if (!last) return 'Человек удалил переписку';
  const text = last.text || (last.hasAttachments ? 'Изображение' : '');
  return last.fromStaff ? 'Вы: ' + text : text;
}

const nameOf = (person: SupportThread['person']) => person.displayName || person.login;

const avatarOf = (who: {
  displayName: string;
  avatarUrl: string | null;
  avatarColorKey: string;
  avatarAccent: string | null;
}) => ({
  name: who.displayName,
  src: who.avatarUrl,
  colorKey: who.avatarColorKey,
  background: who.avatarAccent
});
</script>

<template>
  <Notice v-if="failure && !list" :failure="failure" @retry="reload" />
  <p v-else-if="!list" class="admin-rooms-loading" aria-busy="true">Загружаем обращения…</p>
  <div v-else class="admin-support" :class="{ 'admin-support--idle': !selected }">
    <section class="admin-support__list" aria-label="Обращения">
      <SegmentControl
        kind="tabs"
        size="sm"
        :options="segments"
        :value="status"
        v-bind="{ ariaLabel: 'Обращения по статусу' }"
        @change="chooseStatus"
      />
      <p v-if="threads.length === 0" class="admin-rooms-empty">
        {{ status === 'open' ? 'Открытых обращений нет' : 'Решённых обращений нет' }}
      </p>
      <ul v-else class="admin-support__threads" :aria-label="status === 'open' ? 'Открытые' : 'Решённые'">
        <li v-for="summary in threads" :key="summary.person.id">
          <ListItem
            interactive
            :selected="summary.person.id === selected"
            :avatar="avatarOf({ ...summary.person, displayName: nameOf(summary.person) })"
            @activate="choose(summary.person.id)"
          >
            <template #title>
              {{ nameOf(summary.person) }}
              <span class="admin-metric-mono admin-metric-note">@{{ summary.person.login }}</span>
            </template>
            <!-- The marker sits with the preview: beside the date it squeezed the name down to a letter. -->
            <template #caption>
              <Pill v-if="summary.unread" tone="accent" dot compact>не прочитано</Pill>
              {{ preview(summary) }}
            </template>
            <template #meta>
              <span class="admin-metric-note">{{ formatWhen(summary.lastMessage?.at ?? null) }}</span>
            </template>
          </ListItem>
        </li>
      </ul>
    </section>

    <section class="admin-support-chat" :aria-labelledby="thread ? id + '-chat' : undefined">
      <EmptyState v-if="!selected" class="admin-support-chat__empty" title="Выберите диалог" compact />
      <Notice v-else-if="threadFailure && !loadingThread && !thread" :failure="threadFailure" @retry="reloadThread" />
      <p v-else-if="!thread" class="admin-rooms-loading" aria-busy="true">Загружаем переписку…</p>
      <template v-else>
        <header class="admin-support-chat__header">
          <Avatar v-bind="avatarOf({ ...thread.person, displayName: nameOf(thread.person) })" :size="40" />
          <span class="admin-support-chat__who">
            <h3 :id="id + '-chat'" class="admin-panel__title">{{ nameOf(thread.person) }}</h3>
            <span class="admin-metric-note">
              <span class="admin-metric-mono">@{{ thread.person.login }}</span> ·
              <Button variant="plain" size="inline" @click="emit('openAccount', thread.person.id)"
                >открыть аккаунт</Button
              >
            </span>
          </span>
          <template v-if="thread.rTester === true">
            <Pill tone="success">В тесте R</Pill>
            <Button :disabled="changingRTester" @click="confirmRRemoval = thread.person.id">Убрать из теста</Button>
          </template>
          <Button
            v-else-if="thread.rTester === false"
            :disabled="changingRTester || thread.personState !== 'active' || thread.conversationDeleted"
            @click="changeRTester(true)"
            >Принять в тест</Button
          >
          <Button v-if="thread.status === 'open'" :disabled="resolving" @click="resolve">
            <template #icon><Check aria-hidden="true" /></template>
            Отметить решённым
          </Button>
          <Pill v-else tone="success">Решено {{ formatWhen(thread.resolvedAt) }}</Pill>
        </header>
        <Dialog
          v-if="confirmRRemoval === thread.person.id"
          open
          title="Убрать из теста R?"
          description="VoiceRoom R завершит сеансы этого аккаунта. Чтобы войти снова, понадобится приглашение в тест."
          @close="confirmRRemoval = null"
        >
          <template #footer>
            <Button variant="ghost" @click="confirmRRemoval = null">Отмена</Button>
            <Button variant="danger" @click="changeRTester(false)">Убрать из теста</Button>
          </template>
        </Dialog>

        <div
          ref="history"
          class="admin-support-chat__history"
          role="region"
          aria-label="История сообщений"
          tabindex="0"
          @scroll="trackHistoryScroll"
        >
          <Callout
            v-if="thread.conversationDeleted"
            class="admin-support-chat__notice"
            tone="warning"
            title="Человек удалил переписку"
            text="Заметки и статус остались, ответить уже нельзя."
          />
          <Callout
            v-else-if="closedReason"
            class="admin-support-chat__notice"
            tone="info"
            :title="closedReason"
            text="Ответить от VoiceRoom нельзя, заметки для команды остаются."
          />
          <ol ref="timeline" class="admin-support-chat__timeline" aria-label="Переписка">
            <li v-for="entry in timeline" :key="entry.key">
              <Callout v-if="entry.kind === 'note'" tone="info" title="Заметка для команды" role="note">
                <p class="admin-support-note__body">{{ entry.note.body }}</p>
                <p class="admin-support-note__meta admin-metric-note">
                  {{ entry.note.authorName }}, {{ formatWhen(entry.note.createdAt) }}
                </p>
              </Callout>
              <div v-else class="admin-support-message">
                <Avatar
                  v-if="entry.message.fromPerson"
                  v-bind="avatarOf({ ...thread.person, displayName: nameOf(thread.person) })"
                  :size="32"
                />
                <Avatar v-else v-bind="avatarOf(thread.official)" brand :size="32" />
                <div class="admin-support-message__body">
                  <span class="admin-support-message__author">
                    <strong
                      >{{ entry.message.fromPerson ? nameOf(thread.person) : thread.official.displayName
                      }}<OfficialMark v-if="!entry.message.fromPerson" badge="official" :size="16"
                    /></strong>
                    <span class="admin-metric-note">
                      {{ formatWhen(entry.message.createdAt)
                      }}<template v-if="entry.message.staffName"> · ответил {{ entry.message.staffName }}</template>
                    </span>
                  </span>
                  <p v-if="entry.message.body" class="admin-support-message__text">{{ entry.message.body }}</p>
                  <div v-if="entry.message.attachments.length" class="admin-support-message__attachments">
                    <template v-for="attachment in entry.message.attachments" :key="attachment.id">
                      <div
                        v-if="
                          attachment.kind === 'file' ||
                          (attachment.kind === 'diagnostics' && attachment.name && typeof attachment.bytes === 'number')
                        "
                        class="admin-support-message__file-row"
                      >
                        <FileAttachment
                          class="admin-support-message__file"
                          preserve-extension
                          :kind="attachment.kind === 'file' ? 'file' : 'diagnostics'"
                          :name="attachment.name || 'Файл'"
                          :bytes="attachment.bytes ?? null"
                          :mime-type="attachment.mimeType"
                          :url="attachment.url"
                        />
                      </div>
                      <img
                        v-else-if="attachment.url && (attachment.kind ?? 'image') === 'image'"
                        class="admin-support-message__image"
                        :src="attachment.url"
                        :width="attachment.width ?? undefined"
                        :height="attachment.height ?? undefined"
                        alt="Изображение из переписки"
                        loading="lazy"
                      />
                    </template>
                  </div>
                </div>
              </div>
            </li>
          </ol>
        </div>

        <form class="admin-support-composer" @submit.prevent="send">
          <SegmentControl
            size="sm"
            :options="modes"
            :value="activeMode"
            v-bind="{ ariaLabel: 'Что отправить' }"
            @change="chooseMode"
          />
          <Field :id="id + '-draft'" visually-hidden-label :label="activeMode === 'note' ? 'Заметка' : 'Ответ'">
            <Textarea
              v-model="draft"
              variant="compact"
              :maxlength="SUPPORT_TEXT_MAX_LENGTH"
              :show-count="false"
              :placeholder="placeholder"
            />
          </Field>
          <Callout v-if="error" tone="danger" :title="error" role="alert" />
          <div class="admin-support-composer__actions">
            <Button
              type="submit"
              :variant="activeMode === 'note' ? undefined : 'primary'"
              :disabled="sending || !draft.trim()"
            >
              {{ activeMode === 'note' ? 'Сохранить заметку' : 'Отправить' }}
            </Button>
          </div>
        </form>
      </template>
    </section>
  </div>
</template>
