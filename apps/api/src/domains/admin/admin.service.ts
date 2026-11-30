// The admin panel's use cases: whether an account is a platform
// administrator, and for one, the product and server numbers over the span it
// asks for. A non-admin gets null from every read, which the route answers
// with 403.

import {
  MAX_PRODUCT_DAYS,
  SYSTEM_KEEP_DAYS,
  type AdminOverview,
  type LiveNumbers,
  type ProductQuery,
  type ProductStats,
  type SystemNode,
  type SystemNodeSample,
  type SystemQuery,
  type SystemSample,
  type SystemStats
} from '@voiceroom/shared/contracts/admin';
import type { RoomMediaRegion } from '@voiceroom/shared/contracts/rooms';
import type { CallFeedbackRepository } from '../feedback/call-feedback.repository.ts';
import type { AdminStatsRepository } from './admin-stats.repository.ts';
import type { StoredSystemSnapshot, SystemSnapshotRepository } from '../ops/system-snapshot.repository.ts';
import type { StaffCheck } from '../staff/staff-check.ts';

/** Activity days, voice stays and peaks are recorded from this Moscow day on (release 2.8.8). */
export const TRACKING_SINCE = '2026-10-15';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_PRODUCT_DAYS = 30;
const RETENTION_WEEKS = 12;
const DEFAULT_SYSTEM_MS = DAY_MS;
const MIN_SYSTEM_MS = 5 * 60 * 1000;
/** About this many points on a server chart, whatever the span. */
const SYSTEM_POINTS = 360;
const LARGEST_BUCKET_SECONDS = 86400;
const BUCKET_SECONDS = [60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, LARGEST_BUCKET_SECONDS];

const moscowDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Moscow',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

/** The Moscow day of a moment, 'YYYY-MM-DD'. */
export function moscowDay(at: number): string {
  return moscowDate.format(at);
}

function dayNumber(day: string | undefined): number | null {
  if (!day) return null;
  const time = Date.parse(`${day}T00:00:00Z`);
  // 2026-02-31 parses to March; only a day that reads back the same is real.
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day ? time / DAY_MS : null;
}

const dayString = (number: number) => new Date(number * DAY_MS).toISOString().slice(0, 10);

/**
 * The days a product request covers: both ends included, never past today,
 * reversed ends swapped, at most MAX_PRODUCT_DAYS, and starting no earlier
 * than the first account (or ending on it when the whole span is before it).
 */
export function productSpan(query: ProductQuery, today: string, firstDay: string | null): { from: string; to: string } {
  const last = dayNumber(today);
  if (last === null) throw new RangeError(`not a day: ${today}`);
  let to = dayNumber(query.to) ?? last;
  let from = dayNumber(query.from) ?? Math.min(to, last) - (DEFAULT_PRODUCT_DAYS - 1);
  if (from > to) [from, to] = [to, from];
  to = Math.min(to, last);
  from = Math.min(from, to);
  from = Math.max(from, to - (MAX_PRODUCT_DAYS - 1));
  const first = dayNumber(firstDay ?? undefined);
  if (first !== null && from < first) from = Math.min(first, to);
  return { from: dayString(from), to: dayString(to) };
}

/**
 * The moments a server request covers: never past now nor before the kept
 * minutes, reversed ends swapped, at least five minutes, in buckets that give
 * about SYSTEM_POINTS points.
 */
export function systemSpan(query: SystemQuery, now: number): { from: number; to: number; bucketSeconds: number } {
  const parse = (value: string | undefined) => (value === undefined ? null : Number(value));
  let to = parse(query.to) ?? now;
  let from = parse(query.from) ?? Math.min(to, now) - DEFAULT_SYSTEM_MS;
  if (from > to) [from, to] = [to, from];
  to = Math.min(to, now);
  from = Math.min(from, to);
  const kept = now - SYSTEM_KEEP_DAYS * DAY_MS;
  from = Math.max(from, kept);
  to = Math.max(to, from);
  if (to - from < MIN_SYSTEM_MS) from = to - MIN_SYSTEM_MS;
  const seconds = (to - from) / 1000;
  const bucketSeconds = BUCKET_SECONDS.find((bucket) => seconds / bucket <= SYSTEM_POINTS) ?? LARGEST_BUCKET_SECONDS;
  return { from, to, bucketSeconds };
}

type Payload<T> = Omit<T, 'ok'>;

interface LiveRoomCount {
  roomId: string;
  since: number | null;
  mediaRegion: RoomMediaRegion;
  voicePeers: number;
}

function primarySample({ secondarySfu: _secondarySfu, ...sample }: StoredSystemSnapshot): SystemSample {
  return sample;
}

function secondarySample(snapshot: StoredSystemSnapshot | null): SystemNodeSample | null {
  if (!snapshot?.secondarySfu) return null;
  const { at, secondarySfu } = snapshot;
  return {
    at,
    ...secondarySfu,
    cpuPct: secondarySfu.sfuCpuPct,
    memUsedBytes: secondarySfu.sfuRssBytes,
    load1: null,
    memTotalBytes: null,
    diskUsedBytes: null,
    diskTotalBytes: null,
    dbBytes: null,
    apiRssBytes: null,
    eventLoopP99Ms: null,
    wsConnections: null,
    guestConnections: null,
    voicePeers: null,
    voiceRooms: null,
    httpRequests: null,
    http5xx: null,
    httpAvgMs: null,
    videoScreensMax: null,
    videoCamerasMax: null,
    videoMbpsMax: null,
    videoBudgetMbps: null,
    mediaLowered: null,
    mediaRefused: null
  };
}

export interface AdminServiceDeps {
  staff: StaffCheck;
  stats(): Pick<AdminStatsRepository, 'overview' | 'productDays' | 'retention' | 'openReports' | 'firstAccountDay'>;
  systemSnapshots(): Pick<SystemSnapshotRepository, 'latest' | 'buckets'>;
  live(): LiveNumbers;
  liveRooms(): LiveRoomCount[];
  /** How "how was the call?" was answered; unavailable while the store is. */
  feedback(): Pick<CallFeedbackRepository, 'summarize'>;
  livekitEnabled(): boolean;
  secondaryMediaConfigured: boolean;
  version: string;
  startedAt: number;
  now?: () => number;
}

export function createAdminService(deps: AdminServiceDeps) {
  const now = deps.now ?? Date.now;
  const allowed = (userId: string) => deps.staff.can(userId, 'stats.view');

  async function overview(userId: string): Promise<Payload<AdminOverview> | null> {
    if (!(await allowed(userId))) return null;
    const at = now();
    const rooms = deps.liveRooms();
    const liveByRegion = (['spb', 'moscow'] as const).map((region) => {
      const regionalRooms = rooms.filter((room) => room.mediaRegion === region);
      return {
        region,
        voiceRooms: regionalRooms.length,
        voicePeers: regionalRooms.reduce((sum, room) => sum + room.voicePeers, 0)
      };
    });
    const [counts, latest, feedbackDay, feedbackWeek] = await Promise.all([
      deps.stats().overview(rooms.flatMap(({ roomId, since }) => (since === null ? [] : [{ roomId, since }]))),
      deps.systemSnapshots().latest(),
      deps.feedback().summarize(new Date(at - DAY_MS)),
      deps.feedback().summarize(new Date(at - 7 * DAY_MS))
    ]);
    const system = latest ? primarySample(latest) : null;
    const systemNodes: SystemNode[] = [{ region: 'spb', role: 'primary', resourceScope: 'host', latest: system }];
    if (deps.secondaryMediaConfigured || latest?.secondarySfu) {
      systemNodes.push({
        region: 'moscow',
        role: 'media',
        resourceScope: 'process',
        latest: secondarySample(latest)
      });
    }
    return {
      live: deps.live(),
      liveByRegion,
      today: {
        day: counts.day,
        activeAccounts: counts.activeToday,
        newAccounts: counts.newToday,
        messages: counts.messagesToday,
        voiceJoins: counts.voiceJoinsToday,
        voiceMinutes: counts.voiceMinutesToday,
        voiceMinutesYesterday: counts.voiceMinutesYesterday,
        voiceMinutesLast7Days: counts.voiceMinutesLast7Days,
        calls: counts.callsToday,
        callsYesterday: counts.callsYesterday,
        callsLast7Days: counts.callsLast7Days,
        widgetCalls: counts.widgetCallsToday,
        widgetGuests: counts.widgetGuestsToday
      },
      totals: {
        accounts: counts.accounts,
        staticRooms: counts.staticRooms,
        temporaryRooms: counts.temporaryRooms,
        messages: counts.messages,
        weeklyActive: counts.weeklyActive,
        monthlyActive: counts.monthlyActive
      },
      openReports: counts.openReports,
      reports: { oldestAt: counts.oldestOpenReportAt, reasons: counts.openReportReasons },
      feedback: { day: feedbackDay, week: feedbackWeek },
      livekit: deps.livekitEnabled(),
      version: deps.version,
      startedAt: deps.startedAt,
      system,
      systemNodes
    };
  }

  async function product(userId: string, query: ProductQuery = {}): Promise<Payload<ProductStats> | null> {
    if (!(await allowed(userId))) return null;
    const stats = deps.stats();
    const { from, to } = productSpan(query, moscowDay(now()), await stats.firstAccountDay());
    const [{ days, accountsBefore }, retention] = await Promise.all([
      stats.productDays(from, to),
      stats.retention(RETENTION_WEEKS)
    ]);
    return { from, to, days, accountsBefore, retention, trackingSince: TRACKING_SINCE };
  }

  async function system(userId: string, query: SystemQuery = {}): Promise<Payload<SystemStats> | null> {
    if (!(await allowed(userId))) return null;
    const { from, to, bucketSeconds } = systemSpan(query, now());
    const snapshots = deps.systemSnapshots();
    const [latest, buckets] = await Promise.all([
      snapshots.latest(),
      snapshots.buckets(new Date(from), new Date(to), bucketSeconds)
    ]);
    const samples = buckets.map(primarySample);
    const secondary = buckets.map(secondarySample).filter((sample) => sample !== null);
    const nodes: NonNullable<SystemStats['nodes']> = [
      { region: 'spb', role: 'primary', resourceScope: 'host', latest: latest ? primarySample(latest) : null, samples }
    ];
    if (deps.secondaryMediaConfigured || latest?.secondarySfu || secondary.length) {
      nodes.push({
        region: 'moscow',
        role: 'media',
        resourceScope: 'process',
        latest: secondarySample(latest),
        samples: secondary
      });
    }
    return { from, to, bucketSeconds, samples, nodes };
  }

  return Object.freeze({ overview, product, system });
}

export type AdminService = ReturnType<typeof createAdminService>;
