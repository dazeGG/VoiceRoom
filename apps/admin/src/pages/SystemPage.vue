<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import { SegmentControl } from '@voiceroom/ui-kit/components';
import MetricExplorer from '../charts/MetricExplorer.vue';
import { formatSampleTime } from '../format.ts';
import { usePeriod } from '../frame.ts';
import Notice from '../Notice.vue';
import { rangeLabel, SYSTEM_PRESETS } from '../time-range.ts';
import { PageSection } from '../ui';
import ServerRegionPicker from '../ui/ServerRegionPicker.vue';
import { SERVER_REGIONS, type RegionSelection } from '../ui/server-region.ts';
import SystemNodePanel from './system/SystemNodePanel.vue';
import { comparable, nodesOf, SYSTEM_GROUPS, systemMetrics, type SystemGroup } from './system/system-explorer.ts';
import { useSystemStats } from './system/use-system-stats.ts';

const DAY = 24 * 60 * 60 * 1000;
/** More metrics than this are set in groups to switch between. */
const GROUPED_FROM = 8;

const region = shallowRef<RegionSelection>('all');
const group = shallowRef<SystemGroup>('resources');
const metricId = shallowRef('');
const range = usePeriod({
  section: 'system',
  presets: SYSTEM_PRESETS,
  withTime: true,
  initial: { kind: 'preset', id: '24h' },
  resolved: () => resolved.value
});
const { data: answers, failure, busy: loading, reload: retry, loadedAt } = useSystemStats(range);
const stats = computed(() => answers.value?.current ?? null);
const resolved = computed(() => (stats.value ? { from: stats.value.from, to: stats.value.to } : null));
const nodes = computed(() => (stats.value ? nodesOf(stats.value) : []));
const selectedNodes = computed(() =>
  nodes.value.filter((node) => region.value === 'all' || node.region === region.value)
);
const times = computed(() =>
  [...new Set(selectedNodes.value.flatMap((node) => node.samples.map((sample) => sample.at)))].sort((a, b) => a - b)
);
const labels = computed(() => {
  const answer = stats.value;
  return answer ? times.value.map((at) => formatSampleTime(at, answer.to - answer.from > DAY)) : [];
});
const bucketNote = computed(() => {
  const seconds = stats.value?.bucketSeconds;
  if (!seconds) return '';
  const span = seconds >= 3600 ? `${seconds / 3600} ч` : `${seconds / 60} мин`;
  return `Точка — ${span}, показан максимум за этот отрезок.`;
});

/** The range before this one, only where the server really has it, bucket for bucket. */
const before = computed(() => {
  const current = stats.value;
  const earlier = answers.value?.before ?? null;
  if (!current || !comparable(current, earlier)) return null;
  return {
    nodes: nodesOf(earlier.stats),
    shiftMs: answers.value?.shiftMs ?? 0,
    bucketMs: current.bucketSeconds * 1000
  };
});
const noComparison = computed(() => Boolean(stats.value) && (answers.value?.shiftMs ?? 0) > 0 && before.value === null);

const metrics = computed(() => systemMetrics(selectedNodes.value, times.value, before.value));
const grouped = computed(() => metrics.value.length > GROUPED_FROM);
const groups = computed(() => SYSTEM_GROUPS.filter((item) => metrics.value.some((metric) => metric.group === item.id)));
const activeGroup = computed(() =>
  groups.value.some((item) => item.id === group.value) ? group.value : (groups.value[0]?.id ?? group.value)
);
const shown = computed(() =>
  grouped.value ? metrics.value.filter((metric) => metric.group === activeGroup.value) : metrics.value
);
const period = computed(() => rangeLabel(range.value, SYSTEM_PRESETS, true).toLowerCase());
const now = computed(() => loadedAt.value ?? Date.now());
const regionNote = computed(() => (region.value === 'all' ? '' : SERVER_REGIONS[region.value].label));
</script>

<template>
  <div class="admin-metric-toolbar">
    <ServerRegionPicker :value="region" label="Сервер" all-label="Оба сервера" @change="region = $event" />
    <span v-if="loading && stats" class="admin-metric-note">Обновляем…</span>
  </div>
  <Notice v-if="failure && !stats" :failure="failure" @retry="retry" />
  <p v-else-if="!stats" class="admin-metric-note" aria-busy="true">Загружаем…</p>
  <div v-else class="admin-system">
    <p v-if="!times.length" class="admin-metric-note">
      {{
        selectedNodes.length
          ? 'Замеров за этот период нет: сервер записывает их раз в минуту.'
          : 'Нет данных по выбранному серверу.'
      }}
    </p>
    <PageSection v-else title="Показатели">
      <template #note>
        {{ bucketNote }}
        <template v-if="noComparison"> Прошлый период сравнить нельзя: сервер хранит минуты 30 дней.</template>
      </template>
      <!-- @vue-generic {SystemGroup} -->
      <SegmentControl
        v-if="grouped && groups.length > 1"
        class="admin-system__groups"
        :value="activeGroup"
        :options="groups.map((item) => ({ value: item.id, label: item.label }))"
        v-bind="{ ariaLabel: 'Группа показателей' }"
        size="sm"
        @change="group = $event"
      />
      <MetricExplorer
        v-model="metricId"
        :metrics="shown"
        :labels="labels"
        :period="regionNote ? `${period} · ${regionNote}` : period"
        :legend="{ current: 'этот период', previous: 'прошлый период' }"
        label="Показатель сервера"
      />
    </PageSection>
    <div v-if="selectedNodes.length" class="admin-system__nodes">
      <SystemNodePanel v-for="node in selectedNodes" :key="node.region" :node="node" :now="now" />
    </div>
  </div>
</template>
