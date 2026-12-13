// The server's charts as metrics for the explorer: each series of a chart is a metric of its own, set in three groups.

import type { SystemNodeSample, SystemNodeSeries, SystemStats } from '@voiceroom/shared/contracts/admin';
import type { ExplorerMetric } from '../../charts/metric-explorer.ts';
import { formatBytes, formatMs, formatPercent } from '../../format.ts';
import { SERVER_REGIONS } from '../../ui/server-region.ts';
import { lossIn, lossOut, MEDIA_MIN_PACKETS, percent, primaryNode } from '../system-metrics.ts';

export type SystemGroup = 'resources' | 'calls' | 'api';

export const SYSTEM_GROUPS: readonly { id: SystemGroup; label: string }[] = [
  { id: 'resources', label: 'Ресурсы' },
  { id: 'calls', label: 'Звонки' },
  { id: 'api', label: 'API' }
];

export interface SystemMetric extends ExplorerMetric {
  group: SystemGroup;
}

type Node = Pick<SystemNodeSeries, 'role' | 'resourceScope'>;

interface Config {
  id: string;
  group: SystemGroup;
  label: string;
  pick: (sample: SystemNodeSample) => number | null;
  mode: ExplorerMetric['mode'];
  format: (value: number) => string;
  changeUnit?: ExplorerMetric['changeUnit'];
  what: string;
}

const oneDecimal = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const twoDecimals = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const MB = 1024 ** 2;

const number = (value: number) => oneDecimal.format(value);
const mbit = (value: number) => `${oneDecimal.format(value)} Мбит/с`;
// Server-wide loss is usually well under a percent: two decimals tell 0.05 % from 0.5 %.
const lossPercent = (value: number) => `${twoDecimals.format(value)}%`;
const megabytes = (value: number) => `${Math.round(value)} МБ`;

/** A minute's bytes as megabits a second; a point keeps its busiest minute. */
const mbps = (bytes: number | null) => (bytes === null ? null : (bytes * 8) / 60 / 1_000_000);

const scaled = (value: number | null, unit: number) => (value === null ? null : value / unit);

const retransmitShare = (sample: SystemNodeSample) =>
  sample.sfuRetransmitOut === null || sample.sfuPacketsOut === null || sample.sfuPacketsOut < MEDIA_MIN_PACKETS
    ? null
    : (sample.sfuRetransmitOut / sample.sfuPacketsOut) * 100;

const BUSIEST = 'самая загруженная минута точки, среднее по точкам';
const PEAK = 'пик за точку, среднее по точкам';

/** What can be said of a node: the host's resources only where it is a host, the API's only on the primary. */
function configsOf(node: Node): Config[] {
  const host = node.resourceScope === 'host';
  const primary = node.role === 'primary';
  const configs: Config[] = [
    {
      id: 'cpu',
      group: 'resources',
      label: host ? 'Процессор' : 'Процессор LiveKit',
      pick: (sample) => sample.cpuPct,
      mode: 'average',
      format: formatPercent,
      changeUnit: 'points',
      what: host
        ? 'Загрузка всего сервера, все ядра; точка — максимум за отрезок, цифра — среднее по точкам.'
        : 'Доля одного логического ядра, которую занимает LiveKit; точка — максимум за отрезок.'
    },
    host
      ? {
          id: 'memory',
          group: 'resources',
          label: 'Память',
          pick: (sample) => percent(sample.memUsedBytes, sample.memTotalBytes),
          mode: 'average',
          format: formatPercent,
          changeUnit: 'points',
          what: 'Занятая часть памяти сервера; точка — максимум за отрезок.'
        }
      : {
          id: 'memory',
          group: 'resources',
          label: 'Память LiveKit',
          pick: (sample) => sample.memUsedBytes,
          mode: 'average',
          format: formatBytes,
          what: 'Память процесса LiveKit; точка — максимум за отрезок.'
        }
  ];
  if (host) {
    configs.push({
      id: 'disk',
      group: 'resources',
      label: 'Диск',
      pick: (sample) => percent(sample.diskUsedBytes, sample.diskTotalBytes),
      mode: 'last',
      format: formatPercent,
      changeUnit: 'points',
      what: 'Занятая часть диска; цифра — последнее измерение периода.'
    });
  }
  if (primary) {
    configs.push(
      {
        id: 'db',
        group: 'resources',
        label: 'База данных',
        pick: (sample) => scaled(sample.dbBytes, MB),
        mode: 'last',
        format: megabytes,
        what: 'Размер базы на диске; цифра — последнее измерение периода.'
      },
      {
        id: 'api-memory',
        group: 'resources',
        label: 'Память API',
        pick: (sample) => scaled(sample.apiRssBytes, MB),
        mode: 'average',
        format: megabytes,
        what: 'Память процесса API; точка — максимум за отрезок.'
      }
    );
  }
  if (host) {
    configs.push(
      {
        id: 'livekit-cpu',
        group: 'resources',
        label: 'Процессор LiveKit',
        pick: (sample) => sample.sfuCpuPct,
        mode: 'average',
        format: formatPercent,
        changeUnit: 'points',
        what: 'Доля LiveKit в загрузке сервера, в том же масштабе, что и «Процессор».'
      },
      {
        id: 'livekit-memory',
        group: 'resources',
        label: 'Память LiveKit',
        pick: (sample) => scaled(sample.sfuRssBytes, MB),
        mode: 'average',
        format: megabytes,
        what: 'Память процесса LiveKit; точка — максимум за отрезок.'
      }
    );
  }

  configs.push(
    {
      id: 'traffic-out',
      group: 'calls',
      label: 'Трафик от сервера',
      pick: (sample) => mbps(sample.sfuBytesOut),
      mode: 'average',
      format: mbit,
      what: `Голос, видео и демонстрации всех звонков к слушателям; ${BUSIEST}.`
    },
    {
      id: 'traffic-in',
      group: 'calls',
      label: 'Трафик к серверу',
      pick: (sample) => mbps(sample.sfuBytesIn),
      mode: 'average',
      format: mbit,
      what: `Голос, видео и демонстрации всех звонков от говорящих; ${BUSIEST}.`
    },
    {
      id: 'loss-in',
      group: 'calls',
      label: 'Потери к серверу',
      pick: lossIn,
      mode: 'average',
      format: lossPercent,
      changeUnit: 'points',
      what: `Доля потерянных пакетов от говорящих за всю точку. Меньше ${MEDIA_MIN_PACKETS} пакетов — без цифры.`
    },
    {
      id: 'loss-out',
      group: 'calls',
      label: 'Потери от сервера',
      pick: lossOut,
      mode: 'average',
      format: lossPercent,
      changeUnit: 'points',
      what: `Доля пакетов, что не дошли до слушателей, по их отчётам. Меньше ${MEDIA_MIN_PACKETS} пакетов — без цифры.`
    },
    {
      id: 'retransmit',
      group: 'calls',
      label: 'Отправлено повторно',
      pick: retransmitShare,
      mode: 'average',
      format: lossPercent,
      changeUnit: 'points',
      what: `Доля пакетов, которые сервер отправил ещё раз. Меньше ${MEDIA_MIN_PACKETS} пакетов — без цифры.`
    }
  );
  if (primary) {
    configs.push(
      {
        id: 'connections',
        group: 'calls',
        label: 'Подключения',
        pick: (sample) => sample.wsConnections,
        mode: 'average',
        format: number,
        what: 'Вкладки и приложения, открытые одновременно; пик за точку, среднее по точкам.'
      },
      {
        id: 'guest-connections',
        group: 'calls',
        label: 'Из них гостей',
        pick: (sample) => sample.guestConnections,
        mode: 'average',
        format: number,
        what: `Подключения гостей без аккаунта; ${PEAK}.`
      },
      {
        id: 'voice-peers',
        group: 'calls',
        label: 'Людей в войсе',
        pick: (sample) => sample.voicePeers,
        mode: 'average',
        format: number,
        what: `Сколько человек было в голосе одновременно; ${PEAK}.`
      }
    );
  }
  configs.push(
    {
      id: 'screens',
      group: 'calls',
      label: 'Демонстрации экрана',
      pick: (sample) => sample.videoScreensMax,
      mode: 'average',
      format: number,
      what: `Сколько шло одновременно; ${PEAK}. Только числа, без людей и комнат.`
    },
    {
      id: 'cameras',
      group: 'calls',
      label: 'Камеры',
      pick: (sample) => sample.videoCamerasMax,
      mode: 'average',
      format: number,
      what: `Сколько шло одновременно; ${PEAK}. Только числа, без людей и комнат.`
    },
    {
      id: 'video-traffic',
      group: 'calls',
      label: 'Видеотрафик',
      pick: (sample) => sample.videoMbpsMax,
      mode: 'average',
      format: mbit,
      what: `Сколько видео сервер раздаёт зрителям по своему расчёту; ${PEAK}.`
    },
    {
      id: 'video-limit',
      group: 'calls',
      label: 'Лимит видеотрафика',
      pick: (sample) => sample.videoBudgetMbps,
      mode: 'average',
      format: mbit,
      what: 'Самый низкий лимит за точку: он меньше, когда в голосе много людей.'
    },
    {
      id: 'lowered',
      group: 'calls',
      label: 'Видео в пониженном качестве',
      pick: (sample) => sample.mediaLowered,
      mode: 'sum',
      format: number,
      what: 'Старты стримов, которые сервер пустил в пониженном качестве, потому что занят; сумма за период.'
    },
    {
      id: 'refused',
      group: 'calls',
      label: 'Отказано в видео',
      pick: (sample) => sample.mediaRefused,
      mode: 'sum',
      format: number,
      what: 'Старты стримов, которые сервер не пустил: занят или в комнате уже предел экранов; сумма за период.'
    }
  );
  if (primary) {
    configs.push(
      {
        id: 'latency',
        group: 'api',
        label: 'Ответ API',
        pick: (sample) => sample.httpAvgMs,
        mode: 'average',
        format: formatMs,
        what: 'Средний ответ на запрос, взвешенный по числу запросов.'
      },
      {
        id: 'event-loop',
        group: 'api',
        label: 'Задержка цикла (p99)',
        pick: (sample) => sample.eventLoopP99Ms,
        mode: 'average',
        format: formatMs,
        what: 'Насколько API опаздывает с очередной работой: 99 из 100 раз быстрее этого. Точка — максимум за отрезок.'
      },
      {
        id: 'requests',
        group: 'api',
        label: 'Успешные запросы',
        pick: (sample) => (sample.httpRequests === null ? null : sample.httpRequests - (sample.http5xx ?? 0)),
        mode: 'sum',
        format: number,
        what: 'Запросы к API без ошибок сервера; сумма за период.'
      },
      {
        id: 'errors',
        group: 'api',
        label: 'Ошибки сервера (5xx)',
        pick: (sample) => sample.http5xx,
        mode: 'sum',
        format: number,
        what: 'Запросы, на которые API ответил ошибкой сервера; сумма за период.'
      }
    );
  }
  return configs;
}

/** The nodes of an answer; one that predates the nodes has the primary one with its own samples. */
export function nodesOf(answer: SystemStats): SystemNodeSeries[] {
  return answer.nodes ?? [{ ...primaryNode(answer.samples.at(-1) ?? null), samples: answer.samples }];
}

/** Buckets are cut from this moment on, as the server cuts them. */
const BUCKET_ANCHOR = Date.UTC(2000, 0, 1);

const bucketOf = (at: number, bucketMs: number) =>
  Math.floor((at - BUCKET_ANCHOR) / bucketMs) * bucketMs + BUCKET_ANCHOR;

export interface BeforeView {
  nodes: readonly SystemNodeSeries[];
  /** How far the points of the earlier range lie behind those of this one. */
  shiftMs: number;
  bucketMs: number;
}

/**
 * The metrics of the chosen nodes over `times`, each with the earlier range's values beside it, aligned by bucket.
 * Something that was not measured in the range is left out: the list holds only what can be drawn.
 */
export function systemMetrics(
  nodes: readonly SystemNodeSeries[],
  times: readonly number[],
  before: BeforeView | null
): SystemMetric[] {
  const built = nodes.flatMap((node) => {
    const samples = new Map(node.samples.map((sample) => [sample.at, sample]));
    const earlier = before?.nodes.find((candidate) => candidate.region === node.region);
    const earlierSamples = earlier ? new Map(earlier.samples.map((sample) => [sample.at, sample])) : null;
    return configsOf(node).map((config) => ({ node, config, samples, earlierSamples }));
  });
  // A metric that exists for several of the chosen nodes carries the node's name.
  const copies = new Map<string, number>();
  for (const { config } of built) copies.set(config.id, (copies.get(config.id) ?? 0) + 1);

  return built.flatMap(({ node, config, samples, earlierSamples }) => {
    const current = times.map((at) => {
      const sample = samples.get(at);
      return sample ? config.pick(sample) : null;
    });
    if (!current.some((value) => value !== null)) return [];
    const earlierValues =
      before && earlierSamples
        ? times.map((at) => {
            const sample = earlierSamples.get(bucketOf(at - before.shiftMs, before.bucketMs));
            return sample ? config.pick(sample) : null;
          })
        : undefined;
    const several = (copies.get(config.id) ?? 0) > 1;
    return [
      {
        id: several ? `${config.id}:${node.region}` : config.id,
        group: config.group,
        label: several ? `${config.label} · ${SERVER_REGIONS[node.region].label}` : config.label,
        current,
        previous: earlierValues,
        mode: config.mode,
        format: config.format,
        changeUnit: config.changeUnit,
        what: config.what
      }
    ];
  });
}

/** Whether the answer for the range before really covers it, bucket for bucket, so that it can be set beside this one. */
export function comparable(
  current: SystemStats,
  before: { stats: SystemStats; requestedFrom: number; requestedTo: number } | null
): before is { stats: SystemStats; requestedFrom: number; requestedTo: number } {
  if (!before) return false;
  const { stats, requestedFrom, requestedTo } = before;
  const bucketMs = current.bucketSeconds * 1000;
  return (
    stats.bucketSeconds === current.bucketSeconds &&
    stats.from <= requestedFrom + bucketMs &&
    stats.to >= requestedTo - bucketMs &&
    nodesOf(stats).some((node) => node.samples.length > 0)
  );
}
