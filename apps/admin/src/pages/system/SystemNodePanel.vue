<script setup lang="ts">
import { computed } from 'vue';
import type { SystemNodeSeries } from '@voiceroom/shared/contracts/admin';
import { formatBytes, formatCount, formatMs, formatPercent, formatSince } from '../../format.ts';
import { FactList, FactRow, MeterRow, PageSection } from '../../ui';
import { SERVER_REGIONS } from '../../ui/server-region.ts';
import { lossIn, lossOut, meterLevel, percent } from '../system-metrics.ts';

const props = defineProps<{ node: SystemNodeSeries; now: number }>();

const oneDecimal = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const twoDecimals = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });

/** A minute's bytes as megabits a second; a point keeps its busiest minute. */
const mbps = (bytes: number | null) => (bytes === null ? null : (bytes * 8) / 60 / 1_000_000);
const rate = (value: number | null) => (value === null ? '—' : oneDecimal.format(value));
const loss = (value: number | null) => (value === null ? '—' : `${twoDecimals.format(value)}%`);

const latest = computed(() => props.node.latest);
const host = computed(() => props.node.resourceScope === 'host');
const primary = computed(() => props.node.role === 'primary');
const errors = computed(() =>
  primary.value && props.node.samples.length > 0
    ? props.node.samples.reduce((sum, sample) => sum + (sample.http5xx ?? 0), 0)
    : null
);

const meters = computed(() => {
  const sample = latest.value;
  if (!sample) return [];
  if (!host.value) {
    return [{ label: 'Процессор LiveKit', value: sample.cpuPct, text: formatPercent(sample.cpuPct) }];
  }
  const memory = percent(sample.memUsedBytes, sample.memTotalBytes);
  const disk = percent(sample.diskUsedBytes, sample.diskTotalBytes);
  return [
    { label: 'Процессор', value: sample.cpuPct, text: formatPercent(sample.cpuPct) },
    { label: 'Память', value: memory, text: formatPercent(memory) },
    { label: 'Диск', value: disk, text: formatPercent(disk) }
  ];
});

const facts = computed(() => {
  const sample = latest.value;
  if (!sample) return [];
  const rows: { label: string; value: string }[] = [];
  if (!host.value) rows.push({ label: 'Память LiveKit', value: formatBytes(sample.memUsedBytes) });
  if (host.value) {
    rows.push(
      { label: 'Память', value: `${formatBytes(sample.memUsedBytes)} из ${formatBytes(sample.memTotalBytes)}` },
      { label: 'Диск', value: `${formatBytes(sample.diskUsedBytes)} из ${formatBytes(sample.diskTotalBytes)}` }
    );
    if (sample.load1 !== null) rows.push({ label: 'Нагрузка', value: sample.load1.toFixed(2) });
    rows.push(
      { label: 'Процессор LiveKit', value: formatPercent(sample.sfuCpuPct) },
      { label: 'Память LiveKit', value: formatBytes(sample.sfuRssBytes) }
    );
  }
  rows.push(
    { label: 'Трафик', value: `↓ ${rate(mbps(sample.sfuBytesIn))} ↑ ${rate(mbps(sample.sfuBytesOut))} Мбит/с` },
    { label: 'Потери', value: `↓ ${loss(lossIn(sample))} ↑ ${loss(lossOut(sample))}` }
  );
  if (primary.value || sample.videoMbpsMax !== null) {
    rows.push({
      label: 'Видео',
      value:
        sample.videoMbpsMax === null
          ? 'Нет данных'
          : sample.videoBudgetMbps === null
            ? `${oneDecimal.format(sample.videoMbpsMax)} Мбит/с`
            : `${oneDecimal.format(sample.videoMbpsMax)} из ${oneDecimal.format(sample.videoBudgetMbps)} Мбит/с`
    });
  }
  if (sample.videoScreensMax !== null && sample.videoCamerasMax !== null) {
    rows.push({
      label: 'Экранов и камер',
      value: `${formatCount(sample.videoScreensMax)} · ${formatCount(sample.videoCamerasMax)}`
    });
  }
  if (primary.value) {
    rows.push(
      { label: 'База', value: formatBytes(sample.dbBytes) },
      { label: 'Процесс API', value: formatBytes(sample.apiRssBytes) },
      { label: 'Ответ API', value: formatMs(sample.httpAvgMs) },
      { label: 'Задержка цикла', value: formatMs(sample.eventLoopP99Ms) }
    );
    if (errors.value !== null) rows.push({ label: 'Ошибок 5xx за период', value: formatCount(errors.value) });
  }
  return rows;
});
</script>

<template>
  <PageSection
    :title="SERVER_REGIONS[node.region].label"
    :note="primary ? 'Основной сервер' : 'Только медиа'"
    class="admin-system-node"
  >
    <template v-if="latest">
      <p class="admin-metric-note">Последний замер {{ formatSince(latest.at, now) }} назад</p>
      <div class="admin-system-node__meters">
        <MeterRow
          v-for="meter in meters"
          :key="meter.label"
          :label="meter.label"
          :percent="meter.value"
          :value-text="meter.text"
          :warning="meterLevel(meter.value).warning"
          :error="meterLevel(meter.value).error"
        />
      </div>
      <FactList :label="`${SERVER_REGIONS[node.region].label}: сейчас`">
        <FactRow v-for="fact in facts" :key="fact.label" :label="fact.label" :value="fact.value" />
      </FactList>
    </template>
    <p v-else class="admin-metric-note">Замеров ещё нет</p>
  </PageSection>
</template>
