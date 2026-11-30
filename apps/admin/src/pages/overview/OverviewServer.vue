<script setup lang="ts">
import { computed } from 'vue';
import type { AdminOverview, SystemNode } from '@voiceroom/shared/contracts/admin';
import { formatBytes, formatCount, formatMs, formatPercent, formatSince } from '../../format.ts';
import { Card, EmptyState } from '../../ui';
import ServerRegion from '../../ui/ServerRegion.vue';
import { SERVER_REGIONS } from '../../ui/server-region.ts';
import { percent, primaryNode, worstLoss } from '../system-metrics.ts';

const props = defineProps<{ overview: AdminOverview; errors: number | null; now: number }>();
const nodes = computed(() => props.overview.systemNodes ?? [primaryNode(props.overview.system)]);

function gaugesOf({ latest, resourceScope }: SystemNode) {
  if (!latest || resourceScope !== 'host') return [];
  return [
    {
      label: 'Процессор',
      value: latest.cpuPct,
      detail: latest.load1 === null ? '' : `нагрузка ${latest.load1.toFixed(2)}`
    },
    {
      label: 'Память',
      value: percent(latest.memUsedBytes, latest.memTotalBytes),
      detail: `${formatBytes(latest.memUsedBytes)} из ${formatBytes(latest.memTotalBytes)}`
    },
    {
      label: 'Диск',
      value: percent(latest.diskUsedBytes, latest.diskTotalBytes),
      detail: `${formatBytes(latest.diskUsedBytes)} из ${formatBytes(latest.diskTotalBytes)}`
    }
  ];
}

function tone(value: number | null): string {
  if (value === null) return 'neutral';
  return value >= 90 ? 'danger' : value >= 70 ? 'warning' : 'success';
}
</script>

<template>
  <Card class="admin-overview-nodes">
    <section
      v-for="node in nodes"
      :key="node.region"
      class="admin-overview-server"
      :aria-label="SERVER_REGIONS[node.region].label"
    >
      <header class="admin-overview-server__node">
        <ServerRegion :region="node.region" />
        <p v-if="node.role === 'primary'" class="admin-metric-note">
          Версия {{ overview.version }} · работает {{ formatSince(overview.startedAt, now) }}
        </p>
        <p v-else class="admin-metric-note">Только медиа</p>
        <p v-if="node.latest" class="admin-metric-note">замер {{ formatSince(node.latest.at, now) }} назад</p>
      </header>
      <template v-if="node.latest">
        <div
          v-for="gauge in gaugesOf(node)"
          :key="gauge.label"
          class="admin-overview-server__gauge"
          :class="'admin-tone--' + tone(gauge.value)"
        >
          <span class="admin-overview-server__gauge-head">
            <span>{{ gauge.label }}</span>
            <strong>{{ formatPercent(gauge.value) }}</strong>
          </span>
          <meter
            v-if="gauge.value !== null"
            class="admin-overview-server__meter"
            :aria-label="gauge.label"
            :value="Math.max(0, Math.min(100, gauge.value))"
            :aria-valuetext="formatPercent(gauge.value)"
            min="0"
            low="70"
            high="90"
            max="100"
            optimum="0"
          />
          <span v-else class="admin-overview-server__meter" aria-hidden="true" />
          <span v-if="gauge.detail" class="admin-metric-note">{{ gauge.detail }}</span>
        </div>
        <dl class="admin-overview-server__facts">
          <div v-if="node.resourceScope === 'process'">
            <dt>Процессор LiveKit</dt>
            <dd>{{ formatPercent(node.latest.cpuPct) }}</dd>
          </div>
          <div v-if="node.resourceScope === 'process'">
            <dt>Память LiveKit</dt>
            <dd>{{ formatBytes(node.latest.memUsedBytes) }}</dd>
          </div>
          <div>
            <dt>Потери на LiveKit</dt>
            <dd>{{ formatPercent(worstLoss(node.latest)) }}</dd>
          </div>
          <div v-if="node.role === 'primary'">
            <dt>Задержка API</dt>
            <dd>{{ formatMs(node.latest.httpAvgMs) }}</dd>
          </div>
          <div v-if="node.role === 'primary' && errors !== null">
            <dt>Ошибки 5xx за час</dt>
            <dd>{{ formatCount(errors) }}</dd>
          </div>
          <div v-if="node.latest.videoScreensMax !== null && node.latest.videoCamerasMax !== null">
            <dt>Экранов и камер</dt>
            <dd>{{ formatCount(node.latest.videoScreensMax) }} · {{ formatCount(node.latest.videoCamerasMax) }}</dd>
          </div>
        </dl>
      </template>
      <EmptyState v-else title="Замеров ещё нет" compact />
    </section>
  </Card>
</template>
