<script setup lang="ts">
import { computed } from 'vue';
import { LIVE_GROUP_KINDS, type MetricsReport } from '@voiceroom/shared/contracts/metrics';
import { formatCount, formatHours } from '../../format.ts';
import { Button, Callout, PageSection } from '../../ui';
import { coverageText, GROUP_LABELS, hasCoverage } from '../metric-report.ts';
import { deltaText } from './overview-week.ts';

const props = defineProps<{ report: MetricsReport | null; failed: boolean }>();
const emit = defineEmits<{ retry: []; openAudience: [] }>();
const current = computed(() => props.report?.groups.at(-1));
const previous = computed(() => props.report?.previousComparable);
const covered = computed(() => current.value && hasCoverage(current.value.coverage));
const SINCE = 'к прошлой неделе';
const hoursOf = (seconds: number) => Math.round(seconds / 360) / 10;

const figures = computed(() => {
  const week = current.value;
  if (!week) return [];
  const before = previous.value;
  return [
    {
      label: 'Комнат',
      value: formatCount(week.rooms),
      change: before ? deltaText(week.rooms, before.rooms, SINCE) : null
    },
    {
      label: 'Часов вместе',
      value: formatHours(week.overlapSeconds / 3600),
      change: before ? deltaText(hoursOf(week.overlapSeconds), hoursOf(before.overlapSeconds), SINCE) : null
    },
    {
      label: 'Участников',
      value: formatCount(week.people),
      change: before ? deltaText(week.people, before.people, SINCE) : null
    }
  ];
});
const kinds = computed(() => {
  const week = current.value;
  if (!week) return '';
  return LIVE_GROUP_KINDS.filter((kind) => week.roomKinds[kind].rooms > 0)
    .map((kind) => `${GROUP_LABELS[kind]} ${formatCount(week.roomKinds[kind].rooms)}`)
    .join(' · ');
});
</script>

<template>
  <PageSection title="Живые группы">
    <template #note>
      Эта неделя по Москве{{ current && coverageText(current.coverage) ? ` · ${coverageText(current.coverage)}` : '' }}
      ·
      <Button size="inline" variant="plain" @click="emit('openAudience')">Подробнее</Button>
    </template>
    <Callout v-if="failed && !report" tone="warning">
      Не удалось загрузить продуктовые метрики
      <Button size="sm" variant="plain" @click="emit('retry')">Повторить загрузку метрик</Button>
    </Callout>
    <p v-else-if="!report" aria-busy="true" class="admin-metric-note">Загружаем метрики…</p>
    <template v-else-if="current && covered">
      <dl class="admin-groups">
        <div v-for="figure in figures" :key="figure.label" class="admin-groups__figure">
          <dd class="admin-groups__value">{{ figure.value }}</dd>
          <dt class="admin-groups__label">{{ figure.label }}</dt>
          <dd v-if="figure.change" class="admin-groups__change">{{ figure.change }}</dd>
        </div>
      </dl>
      <p v-if="kinds" class="admin-metric-note">{{ kinds }}</p>
    </template>
    <p v-else class="admin-metric-note">Нет данных за эту неделю</p>
  </PageSection>
</template>
