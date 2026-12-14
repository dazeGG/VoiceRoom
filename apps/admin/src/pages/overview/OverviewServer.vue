<script setup lang="ts">
import { computed } from 'vue';
import type { AdminOverview, SystemNode } from '@voiceroom/shared/contracts/admin';
import { formatBytes, formatCount, formatMs, formatPercent, formatSince } from '../../format.ts';
import { Button, FactList, FactRow, MeterRow, PageSection } from '../../ui';
import { SERVER_REGIONS } from '../../ui/server-region.ts';
import { meterLevel, percent, primaryNode, worstLoss } from '../system-metrics.ts';

const props = defineProps<{ overview: AdminOverview; errors: number | null; now: number }>();
const emit = defineEmits<{ openSystem: [] }>();
const nodes = computed(() => props.overview.systemNodes ?? [primaryNode(props.overview.system)]);
const primary = computed(() => nodes.value.find((node) => node.role === 'primary') ?? null);
const media = computed(() => nodes.value.filter((node) => node.role !== 'primary'));

function metersOf({ latest, resourceScope }: SystemNode) {
  if (!latest || resourceScope !== 'host') return [];
  const memory = percent(latest.memUsedBytes, latest.memTotalBytes);
  const disk = percent(latest.diskUsedBytes, latest.diskTotalBytes);
  return [
    { label: 'Процессор', value: latest.cpuPct, text: formatPercent(latest.cpuPct) },
    { label: 'Память', value: memory, text: formatPercent(memory) },
    { label: 'Диск', value: disk, text: formatPercent(disk) }
  ];
}
</script>

<template>
  <PageSection title="Сервер">
    <template #note>
      Версия {{ overview.version }} · работает {{ formatSince(overview.startedAt, now) }} ·
      <Button size="inline" variant="plain" @click="emit('openSystem')">Подробнее</Button>
    </template>
    <div class="admin-overview-server">
      <section class="admin-overview-server__node" :aria-label="SERVER_REGIONS[primary?.region ?? 'spb'].label">
        <p v-if="media.length" class="admin-overview-server__name">
          {{ SERVER_REGIONS[primary?.region ?? 'spb'].label }}
        </p>
        <div v-if="primary?.latest" class="admin-overview-server__meters">
          <MeterRow
            v-for="meter in metersOf(primary)"
            :key="meter.label"
            :label="meter.label"
            :percent="meter.value"
            :value-text="meter.text"
            :warning="meterLevel(meter.value).warning"
            :error="meterLevel(meter.value).error"
          />
        </div>
        <p v-else class="admin-metric-note">Замеров ещё нет</p>
        <p class="admin-overview-server__line">
          <span class="admin-overview-server__livekit">
            <span
              class="admin-overview-server__dot"
              :class="overview.livekit ? 'admin-tone--success' : 'admin-tone--danger'"
              aria-hidden="true"
            />LiveKit {{ overview.livekit ? 'работает' : 'выключен' }}
          </span>
          <template v-if="primary?.latest">
            <span>Ответ API {{ formatMs(primary.latest.httpAvgMs) }}</span>
            <span v-if="errors !== null">Ошибок 5xx за час: {{ formatCount(errors) }}</span>
          </template>
        </p>
      </section>
      <section
        v-for="node in media"
        :key="node.region"
        class="admin-overview-server__node"
        :aria-label="SERVER_REGIONS[node.region].label"
      >
        <p class="admin-overview-server__name">{{ SERVER_REGIONS[node.region].label }} · только медиа</p>
        <FactList v-if="node.latest" :label="`${SERVER_REGIONS[node.region].label}: медиасервер`">
          <FactRow label="Процессор LiveKit" :value="formatPercent(node.latest.cpuPct)" />
          <FactRow label="Память LiveKit" :value="formatBytes(node.latest.memUsedBytes)" />
          <FactRow label="Потери на LiveKit" :value="formatPercent(worstLoss(node.latest))" />
        </FactList>
        <p v-else class="admin-metric-note">Замеров ещё нет</p>
      </section>
    </div>
  </PageSection>
</template>
