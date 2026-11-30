<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import type { SystemNodeSample, SystemSample } from '@voiceroom/shared/contracts/admin';
import { networkLevelOfValue } from '@voiceroom/shared/network-quality';
import { fetchSystemStats } from '../api/admin.ts';
import { formatBytes, formatMs, formatPercent, formatSampleTime } from '../format.ts';
import { SYSTEM_PRESETS, systemQuery, type TimeRange } from '../time-range.ts';
import { Stat, Stats, type Tone } from '../ui';
import ServerRegionPicker from '../ui/ServerRegionPicker.vue';
import { SERVER_REGIONS, type RegionSelection } from '../ui/server-region.ts';
import { lossIn, lossOut, MEDIA_MIN_PACKETS, percent, primaryNode, worstLoss } from './system-metrics.ts';
import TimeChart from '../charts/TimeChart.vue';
import type { ChartSeries } from '../charts/chart-series.ts';
import Notice from '../Notice.vue';
import TimeRangePicker from '../TimeRangePicker.vue';
import { useAdminResource } from '../use-admin-resource.ts';

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const DAY = 24 * 60 * 60 * 1000;

const gb = (value: number) => `${value.toFixed(1)} ГБ`;
const mb = (value: number) => `${Math.round(value)} МБ`;
const wholePercent = (value: number) => `${Math.round(value)}%`;

const oneDecimal = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const mbit = (value: number) => `${oneDecimal.format(value)} Мбит/с`;
// Server-wide loss is usually well under a percent: two decimals tell 0.05 % from 0.5 %.
const twoDecimals = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const lossPercent = (value: number) => `${twoDecimals.format(value)}%`;
const lossText = (value: number | null) => (value === null ? '—' : lossPercent(value));

/** A minute's bytes as megabits a second; a point keeps its busiest minute. */
function mbps(bytes: number | null): number | null {
  return bytes === null ? null : (bytes * 8) / 60 / 1_000_000;
}

function trafficText(bytes: number | null): string {
  const rate = mbps(bytes);
  return rate === null ? '—' : mbit(rate);
}

const retransmitShare = (sample: SystemSample) =>
  sample.sfuRetransmitOut === null || sample.sfuPacketsOut === null || sample.sfuPacketsOut < MEDIA_MIN_PACKETS
    ? null
    : (sample.sfuRetransmitOut / sample.sfuPacketsOut) * 100;

const LEVEL_TONE = { good: 'success', unstable: 'warning', bad: 'danger' } as const;

/** Loss by the calls' own lines (shared with the room and the timelines); grey when not measured. */
function lossTone(value: number | null): Tone {
  const level = networkLevelOfValue('lossPct', value);
  return level ? LEVEL_TONE[level] : 'neutral';
}

/** A share's status: green under 70%, amber under 90%, red above; grey when not measured. */
function toneOf(value: number | null): Tone {
  if (value === null) return 'neutral';
  return value < 70 ? 'success' : value < 90 ? 'warning' : 'danger';
}

const region = shallowRef<RegionSelection>('all');
const range = shallowRef<TimeRange>({ kind: 'preset', id: '24h' });
const {
  data: stats,
  failure,
  busy: loading,
  reload: retry
} = useAdminResource(() => fetchSystemStats(systemQuery(range.value, SYSTEM_PRESETS, Date.now())), [range], {
  failureText: 'Не удалось загрузить данные сервера'
});
const resolved = computed(() => (stats.value ? { from: stats.value.from, to: stats.value.to } : null));
const nodes = computed(() => {
  const answer = stats.value;
  if (!answer) return [];
  return answer.nodes ?? [{ ...primaryNode(answer.samples.at(-1) ?? null), samples: answer.samples }];
});
const selectedNodes = computed(() =>
  nodes.value.filter((node) => region.value === 'all' || node.region === region.value)
);
const times = computed(() =>
  [...new Set(selectedNodes.value.flatMap((node) => node.samples.map((sample) => sample.at)))].sort((a, b) => a - b)
);
const primarySamples = computed(() => {
  if (!selectedNodes.value.some((node) => node.role === 'primary')) return [];
  return stats.value?.samples ?? [];
});
function labelsFor(points: readonly number[]) {
  const answer = stats.value;
  return answer ? points.map((at) => formatSampleTime(at, answer.to - answer.from > DAY)) : [];
}
const primaryLabels = computed(() => labelsFor(primarySamples.value.map((sample) => sample.at)));
const regionalLabels = computed(() => labelsFor(times.value));
const bucketNote = computed(() => {
  const seconds = stats.value?.bucketSeconds;
  if (!seconds) return '';
  const span = seconds >= 3600 ? `${seconds / 3600} ч` : `${seconds / 60} мин`;
  return `Точка — ${span}, показан максимум за этот отрезок.`;
});
interface SystemChart {
  title: string;
  series: ChartSeries[];
  kind?: 'bar';
  format?: (value: number) => string;
  note?: string;
}

const primaryCharts = computed<SystemChart[]>(() => {
  const samples = primarySamples.value;
  const scaled = (pick: (sample: SystemSample) => number | null, unit: number) =>
    samples.map((sample) => {
      const value = pick(sample);
      return value === null ? null : value / unit;
    });
  const legacyCharts: SystemChart[] = [
    {
      title: 'Процессор',
      format: wholePercent,
      series: [
        { name: 'Загрузка', values: samples.map((sample) => sample.cpuPct), color: 'var(--vr-accent)' },
        { name: 'Из них LiveKit', values: samples.map((sample) => sample.sfuCpuPct), color: 'var(--vr-info)' }
      ],
      note: 'Весь сервер, все ядра; LiveKit — его доля в том же масштабе.'
    },
    {
      title: 'Трафик медиасервера',
      format: mbit,
      series: [
        { name: 'К серверу', values: samples.map((sample) => mbps(sample.sfuBytesIn)), color: 'var(--vr-accent)' },
        {
          name: 'От сервера',
          values: samples.map((sample) => mbps(sample.sfuBytesOut)),
          color: 'var(--vr-success)'
        }
      ],
      note: 'Голос, видео и демонстрации всех звонков; самая загруженная минута точки.'
    },
    {
      title: 'Потери пакетов',
      format: lossPercent,
      series: [
        { name: 'К серверу', values: samples.map(lossIn), color: 'var(--vr-accent)' },
        { name: 'От сервера', values: samples.map(lossOut), color: 'var(--vr-warning)' },
        {
          name: 'Отправлено повторно',
          values: samples.map(retransmitShare),
          color: 'var(--vr-text-3)',
          dashed: true
        }
      ],
      note: `Доля за всю точку: потерянные из всех пакетов медиасервера. К серверу — от говорящих, от сервера — по отчётам слушателей. Меньше ${MEDIA_MIN_PACKETS} пакетов — без цифры.`
    },
    {
      title: 'Память сервера',
      format: gb,
      series: [
        { name: 'Занято', values: scaled((sample) => sample.memUsedBytes, GB), color: 'var(--vr-accent)' },
        {
          name: 'Всего',
          values: scaled((sample) => sample.memTotalBytes, GB),
          color: 'var(--vr-text-3)',
          dashed: true
        }
      ]
    }
  ];
  const charts: SystemChart[] = [
    {
      title: 'Диск',
      format: gb,
      series: [
        { name: 'Занято', values: scaled((sample) => sample.diskUsedBytes, GB), color: 'var(--vr-warning)' },
        {
          name: 'Всего',
          values: scaled((sample) => sample.diskTotalBytes, GB),
          color: 'var(--vr-text-3)',
          dashed: true
        }
      ]
    },
    {
      title: 'База данных',
      format: mb,
      series: [{ name: 'Размер', values: scaled((sample) => sample.dbBytes, MB), color: 'var(--vr-info)' }]
    },
    {
      title: 'Видео',
      series: [
        {
          name: 'Демонстрации экрана',
          values: samples.map((sample) => sample.videoScreensMax),
          color: 'var(--vr-accent)'
        },
        { name: 'Камеры', values: samples.map((sample) => sample.videoCamerasMax), color: 'var(--vr-success)' }
      ],
      note: 'Сколько шло одновременно, пик за точку. Только числа, без людей и комнат.'
    },
    {
      title: 'Видеотрафик',
      format: mbit,
      series: [
        { name: 'Выдано', values: samples.map((sample) => sample.videoMbpsMax), color: 'var(--vr-accent)' },
        {
          name: 'Лимит',
          values: samples.map((sample) => sample.videoBudgetMbps),
          color: 'var(--vr-text-3)',
          dashed: true
        }
      ],
      note: 'Сколько видео сервер раздаёт зрителям по своему расчёту, пик за точку; лимит — самый низкий за точку, он меньше, когда в голосе много людей.'
    },
    {
      title: 'Ограничения видео',
      kind: 'bar',
      series: [
        {
          name: 'Урезано качество',
          values: samples.map((sample) => sample.mediaLowered),
          color: 'var(--vr-warning)'
        },
        { name: 'Отказано', values: samples.map((sample) => sample.mediaRefused), color: 'var(--vr-danger)' }
      ],
      note: 'Старты стримов, которые сервер пустил в пониженном качестве или не пустил: занят или в комнате уже предел экранов.'
    },
    {
      title: 'Память процессов',
      format: mb,
      series: [
        { name: 'API', values: scaled((sample) => sample.apiRssBytes, MB), color: 'var(--vr-accent)' },
        { name: 'LiveKit', values: scaled((sample) => sample.sfuRssBytes, MB), color: 'var(--vr-info)' }
      ]
    },
    {
      title: 'Задержка API',
      format: formatMs,
      series: [
        { name: 'Средний ответ', values: samples.map((sample) => sample.httpAvgMs), color: 'var(--vr-accent)' },
        {
          name: 'Задержка цикла (p99)',
          values: samples.map((sample) => sample.eventLoopP99Ms),
          color: 'var(--vr-warning)'
        }
      ]
    },
    {
      title: 'Подключения',
      series: [
        {
          name: 'Вкладки и приложения',
          values: samples.map((sample) => sample.wsConnections),
          color: 'var(--vr-accent)'
        },
        {
          name: 'Из них гостей',
          values: samples.map((sample) => sample.guestConnections),
          color: 'var(--vr-warning)'
        },
        { name: 'В войсе', values: samples.map((sample) => sample.voicePeers), color: 'var(--vr-success)' }
      ]
    },
    {
      title: 'Запросы',
      kind: 'bar',
      series: [
        {
          name: 'Успешные',
          values: samples.map((sample) => sample.httpRequests - sample.http5xx),
          color: 'var(--vr-accent)'
        },
        { name: 'Ошибки сервера (5xx)', values: samples.map((sample) => sample.http5xx), color: 'var(--vr-danger)' }
      ]
    }
  ];
  // Older API responses still carry the directional charts in the primary samples.
  return stats.value?.nodes ? charts : [...legacyCharts, ...charts];
});

const regionalCharts = computed<SystemChart[]>(() => {
  if (!stats.value?.nodes) return [];
  const aligned = selectedNodes.value.map((node) => ({
    region: node.region,
    samples: new Map(node.samples.map((sample) => [sample.at, sample]))
  }));
  const seriesOf = (metric: (sample: SystemNodeSample) => number | null): ChartSeries[] =>
    aligned.map(({ region, samples }) => ({
      name: SERVER_REGIONS[region].label,
      color: region === 'spb' ? 'var(--vr-info)' : 'var(--vr-warning)',
      values: times.value.map((at) => {
        const sample = samples.get(at);
        return sample ? metric(sample) : null;
      })
    }));

  return [
    {
      title: 'Процессор',
      format: wholePercent,
      series: seriesOf((sample) => sample.cpuPct),
      note: 'Петербург — доля всех ядер сервера. Москва — доля одного логического ядра, которую занимает LiveKit.'
    },
    {
      title: 'Трафик медиасервера',
      format: mbit,
      series: seriesOf((sample) => mbps(sample.sfuBytesOut)),
      note: 'Трафик от сервера, самая загруженная минута точки.'
    },
    {
      title: 'Потери пакетов',
      format: lossPercent,
      series: seriesOf(worstLoss),
      note: `Худшая из измеренных долей потерь к серверу и от него. Меньше ${MEDIA_MIN_PACKETS} пакетов — без цифры.`
    },
    {
      title: 'Память сервера',
      format: formatBytes,
      series: seriesOf((sample) => sample.memUsedBytes),
      note: 'Петербург — занятая память сервера. Москва — память процесса LiveKit.'
    }
  ];
});
</script>

<template>
  <div class="admin-metric-toolbar">
    <TimeRangePicker :value="range" :presets="SYSTEM_PRESETS" with-time :resolved="resolved" @change="range = $event" />
    <ServerRegionPicker :value="region" label="Сервер" all-label="Оба сервера" @change="region = $event" />
    <span v-if="loading && stats" class="admin-metric-note">Обновляем…</span>
    <span v-if="times.length" class="admin-metric-note">{{ bucketNote }}</span>
  </div>
  <Notice v-if="failure && !stats" :failure="failure" @retry="retry" />
  <p v-else-if="!stats" class="admin-metric-note" aria-busy="true">Загружаем…</p>
  <template v-else>
    <h2 v-if="selectedNodes.length" class="admin-system__heading">Сейчас</h2>
    <section v-for="node in selectedNodes" :key="node.region" :aria-label="SERVER_REGIONS[node.region].label">
      <h3 class="admin-system__heading">
        {{ SERVER_REGIONS[node.region].label }} · {{ node.role === 'primary' ? 'основной' : 'только медиа' }}
      </h3>
      <Stats v-if="node.latest" label="Сейчас">
        <template v-if="node.resourceScope === 'host'">
          <Stat
            label="Процессор"
            :dot="toneOf(node.latest.cpuPct)"
            :note="node.latest.load1 === null ? undefined : `нагрузка ${node.latest.load1.toFixed(2)}`"
            >{{ formatPercent(node.latest.cpuPct) }}</Stat
          >
          <Stat
            label="Память"
            :dot="toneOf(percent(node.latest.memUsedBytes, node.latest.memTotalBytes))"
            :note="`${formatBytes(node.latest.memUsedBytes)} из ${formatBytes(node.latest.memTotalBytes)}`"
            >{{ formatPercent(percent(node.latest.memUsedBytes, node.latest.memTotalBytes)) }}</Stat
          >
          <Stat
            label="Диск"
            :dot="toneOf(percent(node.latest.diskUsedBytes, node.latest.diskTotalBytes))"
            :note="`${formatBytes(node.latest.diskUsedBytes)} из ${formatBytes(node.latest.diskTotalBytes)}`"
            >{{ formatPercent(percent(node.latest.diskUsedBytes, node.latest.diskTotalBytes)) }}</Stat
          >
        </template>
        <template v-else>
          <Stat label="Процессор LiveKit" note="доля одного логического ядра">{{
            formatPercent(node.latest.cpuPct)
          }}</Stat>
          <Stat label="Память LiveKit">{{ formatBytes(node.latest.memUsedBytes) }}</Stat>
        </template>
        <template v-if="node.role === 'primary'">
          <Stat label="База" dot="neutral" note="размер на диске">{{ formatBytes(node.latest.dbBytes) }}</Stat>
          <Stat label="Процесс API" dot="neutral" note="память процесса">{{
            formatBytes(node.latest.apiRssBytes)
          }}</Stat>
        </template>
        <Stat
          label="Медиасервер"
          dot="neutral"
          :note="
            node.latest.sfuRssBytes === null
              ? 'LiveKit не ответил'
              : node.resourceScope === 'host'
                ? `процессор ${formatPercent(node.latest.sfuCpuPct)}, память ${formatBytes(node.latest.sfuRssBytes)}`
                : undefined
          "
          >{{
            node.latest.sfuBytesIn === null && node.latest.sfuBytesOut === null
              ? '—'
              : `↓ ${trafficText(node.latest.sfuBytesIn)} · ↑ ${trafficText(node.latest.sfuBytesOut)}`
          }}</Stat
        >
        <Stat
          v-if="node.role === 'primary' || node.latest.videoScreensMax !== null"
          label="Видео"
          :dot="toneOf(percent(node.latest.videoMbpsMax, node.latest.videoBudgetMbps))"
          :note="
            node.latest.videoScreensMax === null
              ? 'нет данных'
              : `экранов ${node.latest.videoScreensMax}, камер ${node.latest.videoCamerasMax ?? 0}`
          "
          >{{
            node.latest.videoMbpsMax === null
              ? '—'
              : node.latest.videoBudgetMbps === null
                ? mbit(node.latest.videoMbpsMax)
                : `${oneDecimal.format(node.latest.videoMbpsMax)} из ${mbit(node.latest.videoBudgetMbps)}`
          }}</Stat
        >
        <Stat label="Потери медиа" :dot="lossTone(worstLoss(node.latest))" note="к серверу / от сервера">{{
          `${lossText(lossIn(node.latest))} / ${lossText(lossOut(node.latest))}`
        }}</Stat>
        <Stat
          v-if="node.role === 'primary'"
          label="Средний ответ"
          dot="neutral"
          :note="`задержка цикла ${formatMs(node.latest.eventLoopP99Ms)}`"
          >{{ formatMs(node.latest.httpAvgMs) }}</Stat
        >
      </Stats>
      <p v-else class="admin-metric-note">Замеров ещё нет</p>
    </section>
    <p v-if="!times.length" class="admin-metric-note">
      {{
        selectedNodes.length
          ? 'Замеров за этот период нет: сервер записывает их раз в минуту.'
          : 'Нет данных по выбранному серверу.'
      }}
    </p>
    <div v-else class="admin-metric-grid">
      <TimeChart v-for="chart in regionalCharts" :key="chart.title" :labels="regionalLabels" v-bind="chart" />
      <template v-if="primarySamples.length">
        <TimeChart v-for="chart in primaryCharts" :key="chart.title" :labels="primaryLabels" v-bind="chart" />
      </template>
    </div>
  </template>
</template>
