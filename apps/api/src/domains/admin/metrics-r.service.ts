import { R_STATISTICS_KEEP_DAYS, type RStatisticsSummary } from '@voiceroom/shared/contracts/r-beta';
import type { MetricsRange } from '@voiceroom/shared/contracts/metrics';
import type { Database } from '../../platform/db/kysely.ts';
import { DomainError } from '../../platform/http/domain-error.ts';
import type { StaffCheck } from '../staff/staff-check.ts';
import { reportDays } from './metrics-range.policy.ts';
import { readRReports, type StoredRReport } from './metrics-r.repository.ts';

const TOP = 10;

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length >> 1;
  const upper = sorted[middle] ?? 0;
  return sorted.length % 2 ? upper : ((sorted[middle - 1] ?? 0) + upper) / 2;
}

/** The names met, most distinct ids first. */
function topByIds(rows: StoredRReport[], namesOf: (row: StoredRReport) => string[]) {
  const ids = new Map<string, Set<string>>();
  for (const row of rows) for (const name of namesOf(row)) ids.set(name, (ids.get(name) ?? new Set()).add(row.id));
  return [...ids]
    .map(([name, seen]) => ({ name, ids: seen.size }))
    .sort((a, b) => b.ids - a.ids || a.name.localeCompare(b.name));
}

function loadSummary(rows: StoredRReport[], kind: 'voice' | 'stream') {
  const loads = rows.flatMap(({ report }) => report[kind] ?? []);
  return {
    reports: loads.length,
    cpuMedian: median(loads.map((load) => load.cpuMedian)),
    memoryMedianMb: median(loads.map((load) => load.memoryMedianMb))
  };
}

function encoderSummary(rows: StoredRReport[]) {
  const encoders = new Map<
    string,
    { encoder: string; hardware: boolean; ids: Set<string>; minutes: number; fps: number[] }
  >();
  for (const { id, report } of rows)
    for (const stream of report.streams ?? []) {
      const key = JSON.stringify([stream.encoder, stream.hardware]);
      const entry = encoders.get(key) ?? {
        encoder: stream.encoder,
        hardware: stream.hardware,
        ids: new Set<string>(),
        minutes: 0,
        fps: []
      };
      entry.ids.add(id);
      entry.minutes += stream.minutes;
      entry.fps.push(stream.fpsMedian);
      encoders.set(key, entry);
    }
  return [...encoders.values()]
    .map(({ ids, fps, ...entry }) => ({ ...entry, ids: ids.size, fpsMedian: median(fps) ?? 0 }))
    .sort((a, b) => b.minutes - a.minutes || a.encoder.localeCompare(b.encoder));
}

export function summarizeRReports(rows: StoredRReport[]) {
  const sum = (field: 'uncleanEnds' | 'freezes' | 'encoderFallbacks') =>
    rows.reduce((total, { report }) => total + report[field], 0);
  const encoders = encoderSummary(rows);
  const minutes = encoders.reduce((total, entry) => total + entry.minutes, 0);
  const hardware = encoders.reduce((total, entry) => total + (entry.hardware ? entry.minutes : 0), 0);
  return {
    reports: rows.length,
    ids: new Set(rows.map((row) => row.id)).size,
    versions: topByIds(rows, ({ report }) => [report.app]),
    cpus: topByIds(rows, ({ report }) => [report.cpu.name]).slice(0, TOP),
    gpus: topByIds(rows, ({ report }) => report.gpus).slice(0, TOP),
    voice: loadSummary(rows, 'voice'),
    stream: loadSummary(rows, 'stream'),
    encoders,
    hardwareShare: minutes ? hardware / minutes : null,
    uncleanEnds: sum('uncleanEnds'),
    freezes: sum('freezes'),
    encoderFallbacks: sum('encoderFallbacks')
  };
}

export function createMetricsRService(deps: { staff: StaffCheck; database(): Database | null; now?: () => number }) {
  return async (actor: string, query: MetricsRange): Promise<RStatisticsSummary | null> => {
    if (!(await deps.staff.can(actor, 'stats.view'))) return null;
    const asOf = new Date(deps.now?.() ?? Date.now());
    const { from, to } = reportDays(query, asOf, 30, R_STATISTICS_KEEP_DAYS);
    const db = deps.database();
    if (!db) throw new DomainError('internal_error', 503, 'Statistics unavailable');
    return { ok: true, from, to, ...summarizeRReports(await readRReports(db, from, to)) };
  };
}
