<script setup lang="ts">
import { computed } from 'vue';
import type { AdminOverview } from '@voiceroom/shared/contracts/admin';
import { formatCount, formatHours, formatPeople, plural } from '../../format.ts';
import { PageSection } from '../../ui';

const props = defineProps<{
  overview: AdminOverview;
  /** Yesterday's active accounts, when the product days are known. */
  activeYesterday: number | null;
  /** Voice hours of yesterday and of the last seven days, when known. */
  hoursYesterday: number | null;
  hoursWeek: number | null;
  /** Without the right to see rooms nothing else shows who is in calls now, so the total goes here. */
  showLiveCalls?: boolean;
}>();

const dateText = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  weekday: 'long',
  day: 'numeric',
  month: 'long'
});

const heading = computed(() => {
  const at = Date.parse(`${props.overview.today.day}T12:00:00+03:00`);
  if (!Number.isFinite(at)) return '';
  const text = dateText.format(at);
  return text.charAt(0).toUpperCase() + text.slice(1);
});

const figures = computed(() => {
  const { live, today } = props.overview;
  const guests = live.guestConnections;
  const callsToday = today.calls === undefined ? null : today.calls + live.voiceRooms;
  return [
    {
      id: 'online',
      value: formatCount(live.onlineAccounts),
      label: 'сейчас онлайн',
      note:
        guests > 0
          ? `и ${formatCount(guests)} ${plural(guests, ['гостевое подключение', 'гостевых подключения', 'гостевых подключений'])}`
          : ''
    },
    {
      id: 'active',
      value: formatCount(today.activeAccounts),
      label: 'были активны',
      note: [
        `новых ${formatCount(today.newAccounts)}`,
        props.activeYesterday === null ? '' : `вчера ${formatCount(props.activeYesterday)}`
      ]
        .filter(Boolean)
        .join(' · ')
    },
    {
      id: 'calls',
      value: callsToday === null ? '—' : formatCount(callsToday),
      label: 'звонков',
      note: [
        props.showLiveCalls && live.voiceRooms > 0
          ? `сейчас ${formatPeople(live.voicePeers)} в ${formatCount(live.voiceRooms)} ${plural(live.voiceRooms, ['комнате', 'комнатах', 'комнатах'])}`
          : live.voiceRooms > 0
            ? `идёт ${formatCount(live.voiceRooms)}`
            : '',
        today.callsYesterday === undefined ? '' : `вчера ${formatCount(today.callsYesterday)}`,
        today.callsLast7Days === undefined ? '' : `за 7 дней ${formatCount(today.callsLast7Days)}`
      ]
        .filter(Boolean)
        .join(' · ')
    },
    {
      id: 'hours',
      value: formatHours(today.voiceMinutes / 60),
      label: 'в войсе',
      note: [
        props.hoursYesterday === null ? '' : `вчера ${formatHours(props.hoursYesterday)}`,
        props.hoursWeek === null ? '' : `за 7 дней ${formatHours(props.hoursWeek)}`
      ]
        .filter(Boolean)
        .join(' · ')
    }
  ];
});
</script>

<template>
  <PageSection title="Сегодня" :note="heading">
    <dl class="admin-today" aria-label="Сегодня">
      <div v-for="figure in figures" :key="figure.id" class="admin-today__figure">
        <dt class="admin-today__label">{{ figure.label }}</dt>
        <dd class="admin-today__value">{{ figure.value }}</dd>
        <dd v-if="figure.note" class="admin-today__note">{{ figure.note }}</dd>
      </div>
    </dl>
  </PageSection>
</template>
