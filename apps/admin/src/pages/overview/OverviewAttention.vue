<script setup lang="ts">
import { Flag, TriangleAlert } from '@lucide/vue';
import { computed } from 'vue';
import type { AdminOverview, LiveRoom, RoomCall } from '@voiceroom/shared/contracts/admin';
import { REPORT_REASON_LABELS } from '@voiceroom/shared/report-labels';
import { formatCount, formatSince, plural } from '../../format.ts';
import type { AdminTab, CallRef } from '../../tabs.ts';
import { Button } from '../../ui';
import { troubleOf } from '../rooms/live-quality.ts';
import { badFeedbackTags, roomName, tagLabel } from './overview-details.ts';

const props = defineProps<{
  overview: AdminOverview;
  rooms: readonly LiveRoom[] | null;
  calls: readonly RoomCall[] | null;
  canReview: boolean;
  now: number;
}>();
const emit = defineEmits<{
  openReports: [];
  openTab: [tab: AdminTab, view?: string];
  openAccount: [accountId: string];
  openCall: [call: CallRef];
}>();

interface Problem {
  id: string;
  icon: 'flag' | 'alert';
  statement: string;
  detail: string;
  action: string;
  primary: boolean;
  open: () => void;
}

const problems = computed(() => {
  const { overview, rooms, calls, canReview, now } = props;
  const list: Problem[] = [];
  if (canReview && overview.openReports > 0) {
    const count = overview.openReports;
    const reasons = (overview.reports?.reasons ?? []).map((reason) => REPORT_REASON_LABELS[reason].toLowerCase());
    const oldest = overview.reports?.oldestAt ?? null;
    list.push({
      id: 'reports',
      icon: 'flag',
      statement: `${formatCount(count)} ${plural(count, ['открытая жалоба', 'открытые жалобы', 'открытых жалоб'])}`,
      detail: [oldest === null ? '' : `самая старая — ${formatSince(oldest, now)} назад`, reasons.join(', ')]
        .filter(Boolean)
        .join(' · '),
      action: 'Разобрать',
      primary: true,
      open: () => emit('openReports')
    });
  }

  const troubled = (rooms ?? []).flatMap((room) => {
    const trouble = troubleOf(room.peers);
    return trouble ? [{ room, count: trouble.count }] : [];
  });
  const troubledPeople = troubled.reduce((sum, { count }) => sum + count, 0);
  if (troubledPeople > 0) {
    list.push({
      id: 'voice',
      icon: 'alert',
      statement: `Плохая связь у ${formatCount(troubledPeople)} ${plural(troubledPeople, ['человека', 'человек', 'человек'])}`,
      detail: troubled.map(({ room, count }) => `${roomName(room)} — ${formatCount(count)}`).join(' · '),
      action: 'Открыть звонки',
      primary: false,
      open: () => emit('openTab', 'calls')
    });
  }

  const overloaded = (rooms ?? []).flatMap((room) => room.peers).filter((peer) => peer.cpuPressure === 'critical');
  if (overloaded.length > 0) {
    const account = overloaded.find((peer) => peer.account)?.account;
    list.push({
      id: 'cpu',
      icon: 'alert',
      statement: `Перегружен процессор: ${formatCount(overloaded.length)} ${plural(overloaded.length, ['клиент', 'клиента', 'клиентов'])}`,
      detail: [
        overloaded.map((peer) => peer.name).join(', '),
        overloaded.some((peer) => peer.relieved) ? 'облегчённый шумодав включён' : ''
      ]
        .filter(Boolean)
        .join(' · '),
      action: 'Кто это',
      primary: false,
      open: () => (account ? emit('openAccount', account.id) : emit('openTab', 'calls'))
    });
  }

  const day = overview.feedback?.day;
  if (day?.bad) {
    const call = calls?.find((item) => item.badFeedback);
    list.push({
      id: 'feedback',
      icon: 'alert',
      statement: `${formatCount(day.bad)} ${plural(day.bad, ['плохой отзыв', 'плохих отзыва', 'плохих отзывов'])} из ${formatCount(day.good + day.bad)} за сутки`,
      detail: badFeedbackTags(day.tags)
        .slice(0, 2)
        .map(({ tag }) => tagLabel(tag).toLowerCase())
        .join(' · '),
      action: call ? 'К звонку' : 'Все отзывы',
      primary: false,
      open: () =>
        call ? emit('openCall', { kind: 'finished', callId: call.id }) : emit('openTab', 'quality', 'feedback')
    });
  }
  return list;
});
</script>

<template>
  <section v-if="problems.length" class="admin-attention" aria-label="Требует внимания">
    <ul class="admin-attention__list">
      <li v-for="problem in problems" :key="problem.id" class="admin-attention__row">
        <Flag
          v-if="problem.icon === 'flag'"
          class="admin-attention__icon admin-attention__icon--danger"
          aria-hidden="true"
        />
        <TriangleAlert v-else class="admin-attention__icon" aria-hidden="true" />
        <p class="admin-attention__text">
          <strong>{{ problem.statement }}</strong>
          <span v-if="problem.detail" class="admin-attention__detail">{{ problem.detail }}</span>
        </p>
        <Button size="sm" :variant="problem.primary ? 'primary' : 'outline'" @click="problem.open">{{
          problem.action
        }}</Button>
      </li>
    </ul>
  </section>
  <p v-else class="admin-metric-note" role="status">Всё спокойно</p>
</template>
