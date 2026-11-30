// The server's own monitoring: each maintenance tick turns the host's counters
// into this minute's numbers, the repository keeps a minute once (summing the
// requests of two ticks in it), folds minutes into buckets for the admin
// panel, prunes what is older than its window, and the migration rolls back.

import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';

import { cpuPercent, createSystemSampler, type HttpTotals } from '../../../src/domains/ops/system-snapshot.service.ts';
import {
  createSystemSnapshotRepository,
  type SystemSnapshot
} from '../../../src/domains/ops/system-snapshot.repository.ts';
import { createHostProbe, type CpuTimes, type HostProbe } from '../../../src/platform/host-probe.ts';
import { createSfuProbe } from '../../../src/platform/livekit-metrics.ts';
import { httpTotals, recordHttpRequest, resetMetricsForTest } from '../../../src/lib/metrics.ts';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { rollBackThrough } from '../../migration-steps.ts';
import { defined } from '../../helpers/assert-defined.ts';
import { AnyRow, queryRows } from '../../helpers/checked.ts';

const SILENT = { log() {}, info() {}, warn() {}, error() {} };
const skip = !process.env.TEST_DATABASE_URL;
const GB = 1024 ** 3;

function fakeHost(overrides: Partial<HostProbe> = {}) {
  const cpu: CpuTimes[] = [];
  const host: HostProbe = {
    cpuTimes: () => cpu.shift() ?? { idle: 0, total: 0 },
    load1: () => 0.5,
    memory: () => ({ totalBytes: 4 * GB, freeBytes: 1 * GB }),
    disk: async () => ({ totalBytes: 100 * GB, freeBytes: 60 * GB }),
    rssBytes: () => 80 * 1024 * 1024,
    takeEventLoopP99Ms: () => 12,
    ...overrides
  };
  return { host, cpu };
}

test('cpu use is the busy share of the time between two readings', () => {
  assert.equal(cpuPercent(null, { idle: 10, total: 20 }), null);
  assert.equal(cpuPercent({ idle: 100, total: 200 }, { idle: 100, total: 200 }), null);
  assert.equal(cpuPercent({ idle: 100, total: 200 }, { idle: 175, total: 300 }), 25);
  assert.equal(cpuPercent({ idle: 100, total: 200 }, { idle: 300, total: 300 }), 0);
});

test('a tick writes the minute from the counters since the last tick and prunes the old ones', async () => {
  const { host, cpu } = fakeHost();
  cpu.push({ idle: 1000, total: 2000 }, { idle: 1060, total: 2100 }, { idle: 1100, total: 2200 });
  const http: HttpTotals[] = [
    { count: 10, errors5xx: 1, durationSecondsSum: 1 },
    { count: 14, errors5xx: 2, durationSecondsSum: 1.2 },
    { count: 14, errors5xx: 2, durationSecondsSum: 1.2 }
  ];
  const recorded: SystemSnapshot[] = [];
  const pruned: Date[] = [];
  let clock = Date.parse('2026-10-16T10:05:42Z');
  const sampler = createSystemSampler({
    host,
    http: () => defined(http.shift(), 'an http reading'),
    live: () => ({ wsConnections: 5, guestConnections: 1, voicePeers: 3, voiceRooms: 1 }),
    sfu: async () => null,
    media: () => null,
    snapshots: () => ({
      record: async (snapshot) => {
        recorded.push(snapshot);
      },
      pruneBefore: async (cutoff) => {
        pruned.push(cutoff);
        return 0;
      }
    }),
    now: () => clock,
    keepMs: 60 * 60 * 1000
  });

  await sampler.sample();
  clock += 60_000;
  await sampler.sample();

  assert.equal(recorded.length, 2);
  const first = defined(recorded[0], 'the first minute');
  const second = defined(recorded[1], 'the second minute');
  assert.equal(first.at.toISOString(), '2026-10-16T10:05:00.000Z');
  assert.equal(first.cpuPct, 40);
  assert.equal(first.memUsedBytes, 3 * GB);
  assert.equal(first.diskUsedBytes, 40 * GB);
  assert.equal(first.diskTotalBytes, 100 * GB);
  assert.equal(first.httpRequests, 4);
  assert.equal(first.http5xx, 1);
  assert.equal(Math.round(defined(first.httpAvgMs, 'the average time')), 50);
  assert.deepEqual([first.wsConnections, first.guestConnections, first.voicePeers, first.voiceRooms], [5, 1, 3, 1]);
  assert.equal(first.eventLoopP99Ms, 12);
  // A quiet minute has no average time, not a zero one.
  assert.equal(second.httpRequests, 0);
  assert.equal(second.httpAvgMs, null);
  assert.equal(second.cpuPct, 60);
  assert.deepEqual(
    pruned.map((cutoff) => cutoff.toISOString()),
    ['2026-10-16T09:05:00.000Z', '2026-10-16T09:06:00.000Z']
  );
});

test('a host without disk figures and an API without a database still sample', async () => {
  const { host } = fakeHost({ disk: async () => null });
  const records: SystemSnapshot[] = [];
  const withDb = createSystemSampler({
    host,
    http: () => ({ count: 0, errors5xx: 0, durationSecondsSum: 0 }),
    live: () => ({ wsConnections: 0, guestConnections: 0, voicePeers: 0, voiceRooms: 0 }),
    sfu: async () => null,
    media: () => null,
    snapshots: () => ({
      record: async (snapshot) => {
        records.push(snapshot);
      },
      pruneBefore: async () => 0
    })
  });
  await withDb.sample();
  const sampled = defined(records[0], 'the sampled minute');
  assert.equal(sampled.diskUsedBytes, null);
  assert.equal(sampled.diskTotalBytes, null);

  const withoutDb = createSystemSampler({
    host,
    http: () => ({ count: 0, errors5xx: 0, durationSecondsSum: 0 }),
    live: () => ({ wsConnections: 0, guestConnections: 0, voicePeers: 0, voiceRooms: 0 }),
    sfu: async () => null,
    media: () => null,
    snapshots: () => null
  });
  await assert.doesNotReject(withoutDb.sample());
});

test('the host probe reads this machine', async () => {
  const probe = createHostProbe({ diskPath: process.cwd() });
  const cpu = probe.cpuTimes();
  assert.ok(cpu.total > 0 && cpu.idle <= cpu.total);
  assert.ok(probe.memory().totalBytes > 0);
  assert.ok(probe.rssBytes() > 0);
  assert.ok(Number.isFinite(probe.load1()));
  const disk = await probe.disk();
  assert.ok(disk === null || disk.totalBytes > 0);
  assert.equal(await createHostProbe({ diskPath: '/no/such/path/here' }).disk(), null);
  // The first reading starts the histogram; the next reports what it measured.
  assert.equal(probe.takeEventLoopP99Ms(), 0);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.ok(probe.takeEventLoopP99Ms() >= 0);
});

test('request totals add up every route and count the server errors', () => {
  resetMetricsForTest();
  recordHttpRequest({ method: 'GET', route: '/a', statusCode: 200, durationMs: 100 });
  recordHttpRequest({ method: 'GET', route: '/a', statusCode: 200, durationMs: 300 });
  recordHttpRequest({ method: 'POST', route: '/b', statusCode: 503, durationMs: 50 });
  assert.deepEqual(httpTotals(), { count: 3, errors5xx: 1, durationSecondsSum: 0.45 });
  resetMetricsForTest();
  assert.deepEqual(httpTotals(), { count: 0, errors5xx: 0, durationSecondsSum: 0 });
});

test(
  'the secondary SFU has its own minute counters and the media migration preserves older rows',
  { skip },
  async (t) => {
    const { cleanup, databaseUrl, pool } = await createTestDatabase(t);
    t.after(cleanup);
    const migration = '20261130121000_track_media_node_analytics';
    const clockStart = Date.parse('2026-11-30T10:00:00Z');
    await rollBackThrough(databaseUrl, migration);
    await pool.query(`INSERT INTO system_snapshots (at, cpu_pct) VALUES ($1, 30)`, [new Date(clockStart)]);
    await pool.query(`INSERT INTO voice_sessions (room_id, joined_at, left_at) VALUES ('legacy', now(), now())`);
    await runMigrations({ databaseUrl, logger: SILENT });

    const repository = createSystemSnapshotRepository({ pool });
    assert.equal((await repository.latest())?.cpuPct, 30);
    assert.equal((await repository.latest())?.secondarySfu, undefined);
    const legacyStays = await pool.query<{ media_region: string | null }>(`SELECT media_region FROM voice_sessions`);
    assert.deepEqual(legacyStays.rows, [{ media_region: null }]);
    await assert.rejects(
      pool.query(`UPDATE voice_sessions SET media_region = 'elsewhere' WHERE room_id = 'legacy'`),
      /voice_sessions_media_region_check/
    );

    const { host, cpu } = fakeHost();
    cpu.push({ idle: 0, total: 0 }, { idle: 80_000, total: 120_000 });
    let tick = 0;
    const probe = createSfuProbe({
      url: 'http://livekit-secondary:6789/metrics',
      fetchText: async () => {
        const reading = ++tick;
        if (reading === 4) throw new Error('scrape failed');
        return `livekit_room_total 1
livekit_packet_bytes{direction="incoming"} ${100 * reading}
livekit_packet_bytes{direction="outgoing"} ${200 * reading}
livekit_packet_total{direction="incoming"} ${10 * reading}
livekit_packet_loss_total{direction="incoming"} ${reading}
livekit_packet_total{direction="outgoing",transmission="initial"} ${20 * reading}
livekit_packet_loss_total{direction="outgoing"} ${2 * reading}
livekit_packet_total{direction="outgoing",transmission="retransmit"} ${3 * reading}
process_cpu_seconds_total ${90 * reading}
process_resident_memory_bytes ${1000 * reading}`;
      }
    });
    let clock = clockStart;
    const sampler = createSystemSampler({
      host,
      http: () => httpTotals(),
      live: () => ({ wsConnections: 5, guestConnections: 1, voicePeers: 3, voiceRooms: 1 }),
      sfu: async () => null,
      secondarySfu: () => probe.read(),
      media: () => null,
      snapshots: () => repository,
      now: () => clock
    });
    clock += 60_000;
    await sampler.sample();
    const latest = defined(await repository.latest(), 'the new snapshot');
    assert.equal(latest.at, clock);
    assert.equal(latest.sfuBytesIn, null);
    assert.deepEqual(latest.secondarySfu, {
      sfuBytesIn: 100,
      sfuBytesOut: 200,
      sfuPacketsIn: 10,
      sfuLostIn: 1,
      sfuPacketsOut: 20,
      sfuLostOut: 2,
      sfuRetransmitOut: 3,
      sfuCpuPct: 150,
      sfuRssBytes: 2000
    });

    clock += 60_000;
    await sampler.sample();
    clock += 60_000;
    await sampler.sample();
    const outage = defined((await repository.latest())?.secondarySfu, 'the failed secondary scrape');
    assert.ok(Object.values(outage).every((value) => value === null));
    const [bucket] = await repository.buckets(new Date(clockStart), new Date(clock), 300);
    assert.equal(bucket?.secondarySfu?.sfuBytesIn, 100);
    assert.equal(bucket?.secondarySfu?.sfuPacketsIn, 20);
    assert.equal(bucket?.secondarySfu?.sfuLostOut, 4);
    assert.equal(bucket?.secondarySfu?.sfuCpuPct, 150);
    assert.equal(bucket?.secondarySfu?.sfuRssBytes, 3000);

    await rollBackThrough(databaseUrl, migration);
    await assert.rejects(pool.query(`SELECT sfu2_sampled FROM system_snapshots`), /does not exist/);
    await assert.rejects(pool.query(`SELECT media_region, media_switched FROM voice_sessions`), /does not exist/);
    assert.equal((await pool.query(`SELECT 1 FROM system_snapshots`)).rowCount, 4);
    assert.equal((await pool.query(`SELECT 1 FROM voice_sessions`)).rowCount, 1);
  }
);

test('minutes are kept once, folded into buckets, pruned, and the migration rolls back', { skip }, async (t) => {
  const { cleanup, databaseUrl } = await createTestDatabase(t);
  const pool = new Pool({ connectionString: databaseUrl });
  t.after(async () => {
    await pool.end();
    await cleanup();
  });
  await runMigrations({ databaseUrl, logger: SILENT });
  const repository = createSystemSnapshotRepository({ pool });
  const minute = (at: string, overrides: Partial<SystemSnapshot> = {}): SystemSnapshot => ({
    at: new Date(at),
    cpuPct: 10,
    load1: 0.2,
    memUsedBytes: 2 * GB,
    memTotalBytes: 4 * GB,
    diskUsedBytes: 10 * GB,
    diskTotalBytes: 50 * GB,
    apiRssBytes: 100,
    eventLoopP99Ms: 5,
    wsConnections: 2,
    guestConnections: 0,
    voicePeers: 1,
    voiceRooms: 1,
    httpRequests: 10,
    http5xx: 0,
    httpAvgMs: 20,
    sfuBytesIn: null,
    sfuBytesOut: null,
    sfuPacketsIn: null,
    sfuLostIn: null,
    sfuPacketsOut: null,
    sfuLostOut: null,
    sfuRetransmitOut: null,
    sfuCpuPct: null,
    sfuRssBytes: null,
    videoScreensMax: null,
    videoCamerasMax: null,
    videoMbpsMax: null,
    videoBudgetMbps: null,
    mediaLowered: null,
    mediaRefused: null,
    ...overrides
  });

  assert.equal(await repository.latest(), null);
  const media = (packetsIn: number, lostIn: number, bytesIn: number): Partial<SystemSnapshot> => ({
    sfuBytesIn: bytesIn,
    sfuBytesOut: bytesIn * 2,
    sfuPacketsIn: packetsIn,
    sfuLostIn: lostIn,
    sfuPacketsOut: packetsIn * 2,
    sfuLostOut: lostIn * 10,
    sfuRetransmitOut: 5,
    sfuCpuPct: 4,
    sfuRssBytes: 80_000_000
  });
  const video = (screens: number, budget: number, lowered: number): Partial<SystemSnapshot> => ({
    videoScreensMax: screens,
    videoCamerasMax: 1,
    videoMbpsMax: screens * 10,
    videoBudgetMbps: budget,
    mediaLowered: lowered,
    mediaRefused: 0
  });
  await repository.record(minute('2026-10-16T10:00:00Z', { ...media(30_000, 15, 22_500_000), ...video(1, 550, 1) }));
  // A restart inside the minute: the requests of both ticks count, and a tick
  // without LiveKit's numbers (its baseline, or no answer) keeps the minute's.
  await repository.record(
    minute('2026-10-16T10:00:00Z', { httpRequests: 5, http5xx: 1, cpuPct: 30, ...video(3, 500, 2) })
  );
  await repository.record(
    minute('2026-10-16T10:01:00Z', {
      cpuPct: 90,
      httpRequests: 30,
      httpAvgMs: 40,
      ...media(10_000, 85, 7_500_000),
      ...video(2, 450, 0)
    })
  );
  await repository.record(minute('2026-10-16T10:02:00Z', { cpuPct: null, httpRequests: 0, httpAvgMs: null }));
  await repository.record(minute('2026-10-16T10:07:00Z', { diskUsedBytes: null, diskTotalBytes: null }));

  const latest = defined(await repository.latest(), 'the latest minute');
  assert.equal(latest.at, Date.parse('2026-10-16T10:07:00Z'));
  assert.equal(latest.diskUsedBytes, null);
  assert.ok(defined(latest.dbBytes, 'the database size') > 0, 'the database measures its own size');

  const rows = await pool.query<{ http_requests: number; http_5xx: number; cpu_pct: number }>(
    `SELECT http_requests, http_5xx, cpu_pct FROM system_snapshots WHERE at = '2026-10-16T10:00:00Z'`
  );
  assert.deepEqual(rows.rows, [{ http_requests: 15, http_5xx: 1, cpu_pct: 30 }]);
  const mediaRow = await pool.query<{ sfu_packets_in: string; sfu_rss_bytes: string }>(
    `SELECT sfu_packets_in, sfu_rss_bytes FROM system_snapshots WHERE at = '2026-10-16T10:00:00Z'`
  );
  assert.deepEqual(mediaRow.rows, [{ sfu_packets_in: '30000', sfu_rss_bytes: '80000000' }]);
  // Two ticks in one minute: the higher video peak, both ticks' lowered starts.
  const videoRow = await pool.query<{ video_screens_max: number; media_lowered: number }>(
    `SELECT video_screens_max, media_lowered FROM system_snapshots WHERE at = '2026-10-16T10:00:00Z'`
  );
  assert.deepEqual(videoRow.rows, [{ video_screens_max: 3, media_lowered: 3 }]);

  const buckets = await repository.buckets(new Date('2026-10-16T09:00:00Z'), new Date('2026-10-16T12:00:00Z'), 300);
  assert.deepEqual(
    buckets.map((bucket) => new Date(bucket.at).toISOString()),
    ['2026-10-16T10:00:00.000Z', '2026-10-16T10:05:00.000Z']
  );
  const busy = defined(buckets[0], 'the busy bucket');
  assert.equal(busy.cpuPct, 90, 'a gauge keeps its highest minute');
  assert.equal(busy.httpRequests, 45);
  assert.equal(busy.http5xx, 1);
  // (15 × 20 + 30 × 40) / 45: weighted by the requests of each minute.
  assert.equal(Math.round(defined(busy.httpAvgMs, 'the average time')), 33);
  // Media packets and losses are summed, so 100 of 40 000 is the bucket's exact share; traffic keeps its busiest minute.
  assert.equal(busy.sfuPacketsIn, 40_000);
  assert.equal(busy.sfuLostIn, 100);
  assert.equal(busy.sfuLostOut, 1000);
  assert.equal(busy.sfuBytesIn, 22_500_000);
  assert.equal(busy.sfuRssBytes, 80_000_000);
  // Video keeps its peak and the tightest budget; lowered starts add up.
  assert.equal(busy.videoScreensMax, 3);
  assert.equal(busy.videoMbpsMax, 30);
  assert.equal(busy.videoBudgetMbps, 450);
  assert.equal(busy.mediaLowered, 3);
  assert.equal(busy.mediaRefused, 0);
  const quiet = defined(buckets[1], 'the bucket without media numbers');
  assert.equal(quiet.videoScreensMax, null);
  assert.equal(quiet.sfuPacketsIn, null);
  assert.equal(quiet.sfuCpuPct, null);
  assert.deepEqual(
    await repository.buckets(new Date('2026-10-16T11:00:00Z'), new Date('2026-10-16T12:00:00Z'), 60),
    []
  );
  // The end bounds the span: the minutes after it stay out.
  const early = await repository.buckets(new Date('2026-10-16T09:00:00Z'), new Date('2026-10-16T10:01:00Z'), 60);
  assert.deepEqual(
    early.map((bucket) => new Date(bucket.at).toISOString()),
    ['2026-10-16T10:00:00.000Z', '2026-10-16T10:01:00.000Z']
  );

  assert.equal(await repository.pruneBefore(new Date('2026-10-16T10:05:00Z')), 3);
  assert.equal((await pool.query('SELECT 1 FROM system_snapshots')).rowCount, 1);

  await rollBackThrough(databaseUrl, '20261026170000_add_video_to_system_snapshots');
  const videoColumns = await queryRows(
    pool,
    AnyRow,
    `SELECT column_name FROM information_schema.columns
      WHERE table_name = 'system_snapshots' AND (column_name LIKE 'video%' OR column_name LIKE 'media%')`
  );
  assert.deepEqual(videoColumns, []);
  await runMigrations({ databaseUrl, logger: SILENT });

  await rollBackThrough(databaseUrl, '20261026160000_add_media_server_to_system_snapshots');
  const columns = await queryRows(
    pool,
    AnyRow,
    `SELECT column_name FROM information_schema.columns WHERE table_name = 'system_snapshots' AND column_name LIKE 'sfu%'`
  );
  assert.deepEqual(columns, []);
  assert.equal(
    defined(await repository.latest().catch(() => null), 'a minute kept through the rollback').voicePeers,
    1
  );
  await runMigrations({ databaseUrl, logger: SILENT });

  await rollBackThrough(databaseUrl, '20261016120000_create_system_snapshots');
  const gone = await queryRows(pool, AnyRow, `SELECT to_regclass('public.system_snapshots') AS name`);
  assert.deepEqual(gone, [{ name: null }]);
  await runMigrations({ databaseUrl, logger: SILENT });
  assert.equal(await repository.latest(), null);
});
