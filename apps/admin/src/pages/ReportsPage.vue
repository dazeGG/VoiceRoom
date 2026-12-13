<script setup lang="ts">
import { FileAttachment } from '@voiceroom/ui-kit/components';
import { Flag, UserRound } from '@lucide/vue';
import { computed, ref, watch } from 'vue';
import type { AdminReport } from '@voiceroom/shared/contracts/reports';
import { REPORT_REASON_LABELS } from '@voiceroom/shared/report-labels';
import { fetchOpenReports, resolveReport } from '../api/admin.ts';
import { formatCount, formatDateTime, plural } from '../format.ts';
import { useRefreshStatus } from '../frame.ts';
import Notice from '../Notice.vue';
import { Avatar, Button, Callout, PageSection, Pill } from '../ui';
import { useAdminResource } from '../use-admin-resource.ts';
import UserReports from './UserReports.vue';

const REFRESH_MS = 60_000;

/** Every open report of one message, the newest first. */
interface ReportedMessage {
  key: string;
  reports: AdminReport[];
  latest: AdminReport;
}

const keyOf = (report: AdminReport) => `${report.target.kind}:${report.target.messageId}`;

/** The reports by message, in the order the newest report of each came in. */
function byMessage(reports: readonly AdminReport[]): ReportedMessage[] {
  const groups = new Map<string, AdminReport[]>();
  for (const report of [...reports].sort((a, b) => b.createdAt - a.createdAt)) {
    const key = keyOf(report);
    const group = groups.get(key);
    if (group) group.push(report);
    else groups.set(key, [report]);
  }
  return [...groups.entries()].flatMap(([key, group]) => {
    const latest = group[0];
    return latest ? [{ key, reports: group, latest }] : [];
  });
}

const placeOf = (report: AdminReport) =>
  report.target.kind === 'room_message'
    ? `Комната «${report.target.roomName || report.target.roomId}»`
    : 'Личное сообщение';

const formatWhen = (value: number | null) => (value ? formatDateTime(value) : 'время неизвестно');

const reportsWord = (count: number) => `${formatCount(count)} ${plural(count, ['жалоба', 'жалобы', 'жалоб'])}`;

const emit = defineEmits<{ resolved: [openLeft: number]; openAccount: [accountId: string] }>();
const {
  data: reports,
  failure,
  busy: loading,
  loadedAt,
  reload: load,
  update: updateReports
} = useAdminResource(fetchOpenReports, [], { failureText: 'Не удалось загрузить жалобы', refreshMs: REFRESH_MS });
const error = ref('');
const busy = ref(false);
/** The message whose last decision was refused, so the reason stands under it. */
const failedKey = ref<string | null>(null);
const userCount = ref<number | null>(null);
const messages = computed(() => byMessage(reports.value ?? []));
useRefreshStatus(() => ({ at: loadedAt.value, everyMs: REFRESH_MS, busy: loading.value, reload: load }));

watch([reports, userCount], ([open, users]) => {
  if (open && users !== null) emit('resolved', open.length + users);
});

async function decide(message: ReportedMessage, action: 'remove_message' | 'dismiss'): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  failedKey.value = null;
  try {
    await resolveReport(message.latest.id, action);
    // The server closed every open report of the same message.
    updateReports((open) => (open ?? []).filter((other) => keyOf(other) !== message.key));
  } catch (cause) {
    failedKey.value = message.key;
    error.value = cause instanceof Error && cause.message ? cause.message : 'Не удалось закрыть жалобу';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Notice v-if="failure && !reports" :failure="failure" @retry="load" />
  <p v-else-if="!reports" class="admin-rooms-loading" aria-busy="true">Загружаем жалобы…</p>
  <PageSection v-else title="Открытые" note="сначала новые, решение закрывает все жалобы на сообщение">
    <p v-if="messages.length === 0" class="admin-rooms-empty">Открытых жалоб нет</p>
    <ul v-else class="admin-reports" aria-label="Открытые жалобы">
      <li v-for="{ key, reports: group, latest: report } in messages" :key="key">
        <article class="admin-report" :aria-labelledby="key + '-reason'">
          <header class="admin-report__head">
            <h3 :id="key + '-reason'" class="admin-report__reason">{{ REPORT_REASON_LABELS[report.reason] }}</h3>
            <Pill v-if="group.length > 1" tone="danger" compact>{{ reportsWord(group.length) }} на это сообщение</Pill>
            <span class="admin-report__when">{{ formatWhen(report.createdAt) }}</span>
          </header>
          <p class="admin-report__who">
            {{ placeOf(report) }} · жалоба от {{ report.reporter.displayName }}
            <span class="admin-metric-mono">@{{ report.reporter.login }}</span>
          </p>

          <div class="admin-report__message">
            <Avatar :name="report.target.authorName || '?'" :size="32" />
            <div class="admin-report__quote">
              <span class="admin-report__author">
                <strong>{{ report.target.authorName || 'Без имени' }}</strong> ·
                {{ formatWhen(report.target.sentAt) }}
                <span v-if="report.target.deleted"> · уже удалено</span>
              </span>
              <p class="admin-report__text" :class="{ 'admin-report__text--deleted': report.target.deleted }">
                {{ report.target.text || '(без текста)' }}
              </p>
              <ul v-if="report.target.attachments?.length" class="admin-report__attachments" aria-label="Вложения">
                <li v-for="attachment in report.target.attachments" :key="attachment.id">
                  <FileAttachment
                    v-if="attachment.kind === 'file'"
                    kind="file"
                    :name="attachment.name || 'Без имени'"
                    :bytes="attachment.bytes ?? null"
                    :mime-type="attachment.mimeType"
                  />
                  <template v-else>
                    {{ attachment.name || 'Без имени' }}
                    <span class="admin-metric-mono">{{ attachment.mimeType }}</span>
                  </template>
                </li>
              </ul>
            </div>
          </div>

          <ul v-if="group.length > 1 || group.some((item) => item.comment)" class="admin-report__comments">
            <li v-for="item in group" :key="item.id">
              <span v-if="group.length > 1" class="admin-report__comment-author">
                <Flag aria-hidden="true" /> {{ item.reporter.displayName }} · {{ REPORT_REASON_LABELS[item.reason] }} ·
                {{ formatWhen(item.createdAt) }}
              </span>
              <span v-if="item.comment" class="admin-report__comment">{{ item.comment }}</span>
            </li>
          </ul>

          <Callout v-if="error && failedKey === key" tone="danger" :title="error" role="alert" />
          <footer class="admin-report__actions">
            <Button
              v-if="report.target.authorUserId"
              variant="ghost"
              size="sm"
              @click="report.target.authorUserId && emit('openAccount', report.target.authorUserId)"
            >
              <template #icon><UserRound aria-hidden="true" /></template>
              Аккаунт автора
            </Button>
            <span class="admin-report__spacer" />
            <Button size="sm" :disabled="busy" @click="decide({ key, reports: group, latest: report }, 'dismiss')"
              >Отклонить</Button
            >
            <Button
              variant="danger"
              size="sm"
              :disabled="busy || report.target.deleted"
              @click="decide({ key, reports: group, latest: report }, 'remove_message')"
              >Удалить сообщение</Button
            >
          </footer>
        </article>
      </li>
    </ul>
  </PageSection>
  <UserReports @resolved="userCount = $event" @open-account="emit('openAccount', $event)" />
</template>
