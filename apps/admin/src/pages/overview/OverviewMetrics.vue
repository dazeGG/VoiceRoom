<script setup lang="ts">
import { computed } from 'vue';
import { LIVE_GROUP_KINDS, type MetricsReport } from '@voiceroom/shared/contracts/metrics';
import { formatCount, formatHours } from '../../format.ts';
import { Button, Callout, Panel, Stat, Stats } from '../../ui';
import { coverageText, GROUP_LABELS, hasCoverage } from '../metric-report.ts';
import OverviewDelta from './OverviewDelta.vue';

const props = defineProps<{ report: MetricsReport | null; failed: boolean }>();
const emit = defineEmits<{ retry: [] }>();
const current = computed(() => props.report?.groups.at(-1));
const activity = computed(() => props.report?.activity.at(-1)?.windows);
const connected = computed(() => props.report?.connected.at(-1));
const previous = computed(() => props.report?.previousComparable);
const covered = computed(() => current.value && hasCoverage(current.value.coverage));
</script>

<template>
  <Panel title="Живые группы на этой неделе по Москве">
    <Callout v-if="failed && !report" tone="warning">
      Не удалось загрузить продуктовые метрики
      <Button size="sm" variant="plain" @click="emit('retry')">Повторить загрузку метрик</Button>
    </Callout>
    <p v-else-if="!report" aria-busy="true" class="admin-metric-note">Загружаем метрики…</p>
    <template v-else-if="current && covered">
      <p v-if="coverageText(current.coverage)" class="admin-metric-note">{{ coverageText(current.coverage) }}</p>
      <Stats label="Живые группы">
        <Stat label="Комнаты с живыми группами">
          {{ formatCount(current.rooms) }}
          <template v-if="previous" #note>
            <OverviewDelta
              :current="current.rooms"
              :previous="previous.rooms"
              unit="к тому же времени прошлой недели"
            />
          </template>
        </Stat>
        <Stat label="Часы совместного присутствия">
          {{ formatHours(current.overlapSeconds / 3600) }}
          <template v-if="previous" #note>
            <OverviewDelta
              :current="Math.round(current.overlapSeconds / 360) / 10"
              :previous="Math.round(previous.overlapSeconds / 360) / 10"
              unit="ч к тому же времени прошлой недели"
            />
          </template>
        </Stat>
        <Stat label="Участники">
          {{ formatCount(current.people) }}
          <template v-if="previous" #note>
            <OverviewDelta
              :current="current.people"
              :previous="previous.people"
              unit="к тому же времени прошлой недели"
            />
          </template>
        </Stat>
      </Stats>
      <Stats label="Типы комнат">
        <Stat
          v-for="kind in LIVE_GROUP_KINDS"
          :key="kind"
          :label="GROUP_LABELS[kind]"
          :note="`${formatCount(current.roomKinds[kind].people)} чел. · ${formatHours(current.roomKinds[kind].overlapSeconds / 3600)}`"
          >{{ formatCount(current.roomKinds[kind].rooms) }}</Stat
        >
      </Stats>
      <p class="admin-metric-note">
        Подключений без известного участника:
        {{ formatCount(current.unknownPersonStays) }} · {{ formatHours(current.unknownPersonSeconds / 3600) }}
      </p>
    </template>
    <p v-else class="admin-metric-note">Нет данных за эту неделю</p>
    <Stats v-if="activity && connected" label="Активность">
      <Stat label="Значимая активность за день" :note="coverageText(activity.dau.coverage)">
        {{ hasCoverage(activity.dau.coverage) ? formatCount(activity.dau.people) : '—' }}
      </Stat>
      <Stat label="Значимая активность за 7 дней" :note="coverageText(activity.wau.coverage)">
        {{ hasCoverage(activity.wau.coverage) ? formatCount(activity.wau.people) : '—' }}
      </Stat>
      <Stat label="Подключавшиеся аккаунты за 7 дней" :note="coverageText(connected.coverage.wau)">
        {{ hasCoverage(connected.coverage.wau) ? formatCount(connected.wau) : '—' }}
      </Stat>
    </Stats>
  </Panel>
</template>
