import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type pg from 'pg';
import { createMetricsHistoryService } from '../../../src/domains/admin/metrics-history.service.ts';
import { createMetricsReportService } from '../../../src/domains/admin/metrics-report.service.ts';
import { createVoiceSessionRepository } from '../../../src/domains/rooms/voice-session.repository.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { rollBackThrough } from '../../migration-steps.ts';

const skip = !process.env.TEST_DATABASE_URL;
const asOf = new Date('2027-02-13T21:00:00Z');
const cutoff = new Date('2026-11-15T21:00:00Z');
const migration = '20261208170000_preserve_voice_quality';
const silent = { log() {}, info() {}, warn() {}, error() {} };

async function seedQuality(pool: pg.Pool) {
  const { rows } = await pool.query<{ id: string }>(`
    INSERT INTO voice_sessions (room_id, client, media_region, metrics_room_kind, joined_at, left_at) VALUES
      ('desktop-stay','desktop_app','spb','static_main','2026-11-15T20:55Z','2026-11-16T00:03Z'),
      ('browser-stay','browser','moscow','temporary_main','2026-11-15T20:00Z','2026-11-15T20:01Z'),
      ('mobile-stay','mobile_app','moscow','widget','2026-11-15T20:00Z','2026-11-15T20:02Z'),
      ('mobile-browser-stay','mobile','moscow','widget','2026-11-15T20:00Z','2026-11-15T20:03Z'),
      ('legacy',NULL,NULL,NULL,'2026-10-30T12:00Z','2026-10-30T12:03Z'),
      ('open-report-day','browser',NULL,'call','2027-02-13T21:00Z','2027-02-13T21:00Z')
    RETURNING id
  `);
  const desktop = rows[0]?.id;
  assert.ok(desktop);
  await pool.query(
    `
    INSERT INTO voice_session_samples (stay_id, at, polls_good, polls_unstable, polls_bad,
      rtt_ms_sum, rtt_polls, jitter_buffer_ms_sum, jitter_buffer_polls,
      uplink_packets, uplink_lost, heard_packets, heard_concealed, heard_gaps)
    SELECT $1, TIMESTAMPTZ '2026-11-15T20:55Z' + n * INTERVAL '1 minute', 6, 2, 1,
      n * 20, 2, n * 15, 3, 100, n, 150, n * 1440, n
    FROM generate_series(1, 4) AS samples(n);
  `,
    [desktop]
  );
  await pool.query(
    `
    INSERT INTO voice_session_samples (stay_id, at, heard_packets, heard_gaps)
    VALUES ($1,'2026-11-15T20:55Z',149,3);
  `,
    [desktop]
  );
  await pool.query(
    `
    INSERT INTO voice_session_samples (stay_id, at, polls_good, rtt_ms_sum, rtt_polls)
    VALUES ($1,'2026-11-15T21:01Z',4,80,2);
  `,
    [desktop]
  );
  await pool.query(`INSERT INTO voice_call_events (stay_id, at, kind) VALUES ($1,'2026-11-15T20:56Z','screen_on')`, [
    desktop
  ]);
  return desktop;
}

function qualityReport(pool: pg.Pool) {
  const report = createMetricsReportService({
    database: () => kyselyOn(pool),
    staff: { can: async (_actor, permission) => permission === 'stats.view' },
    now: () => +asOf
  });
  return async (from: string, to: string) => {
    const answer = await report.report('operator', { from, to });
    assert.ok(answer?.quality);
    return answer.quality;
  };
}

test(
  'daily quality uses call-view sample definitions and joint breakdowns before and after the room scrub',
  { skip },
  async (t) => {
    const { pool, cleanup } = await createTestDatabase(t);
    t.after(cleanup);
    const desktop = await seedQuality(pool);
    const read = qualityReport(pool);
    const days = await read('2026-10-30', '2027-02-14');
    const day = days.find((value) => value.date === '2026-11-15');
    const next = days.find((value) => value.date === '2026-11-16');
    assert.ok(day && next);
    assert.equal(day.frozen, false);
    assert.equal(day.definitionVersion, 1);
    assert.equal(day.timezone, 'Europe/Moscow');
    assert.equal(day.asOf, asOf.toISOString());
    assert.deepEqual(day.coverage, {
      from: '2026-11-14T21:00:00.000Z',
      through: '2026-11-15T21:00:00.000Z',
      observedFrom: '2026-11-14T21:00:00.000Z',
      observedThrough: '2026-11-15T21:00:00.000Z',
      partial: false,
      provisional: false
    });
    assert.deepEqual(day.totals.signals, {
      uplinkLossPct: { count: 4, median: 2.5, p90: 3.7, worst: 4 },
      jitterBufferMs: { count: 4, median: 12.5, p90: 18.5, worst: 20 },
      rttMs: { count: 4, median: 25, p90: 37, worst: 40 },
      concealedPct: { count: 4, median: 2.5, p90: 3.7, worst: 4 },
      gapsPerMin: { count: 4, median: 50, p90: 74, worst: 80 }
    });
    assert.deepEqual(day.totals.polls, {
      count: 36,
      good: 24,
      unstable: 8,
      bad: 4,
      median: 'good',
      p90: 'bad',
      worst: 'bad'
    });
    assert.equal(day.totals.sampledMinutes, 5);
    assert.equal(day.totals.stays, 4);
    assert.equal(day.totals.voiceMinutes, 11);
    assert.deepEqual(
      day.breakdowns.map(({ client, region, roomKind, stays, voiceMinutes, sampledMinutes }) => [
        client,
        region,
        roomKind,
        stays,
        voiceMinutes,
        sampledMinutes
      ]),
      [
        ['browser', 'moscow', 'temporary_main', 1, 1, 0],
        ['desktop_app', 'spb', 'static_main', 1, 5, 5],
        ['mobile', 'moscow', 'widget', 2, 5, 0]
      ]
    );
    assert.deepEqual(next.totals.signals.rttMs, { count: 1, median: 40, p90: 40, worst: 40 });
    assert.equal(next.totals.voiceMinutes, 183);
    assert.equal(days[0]?.coverage.partial, true);
    assert.equal(days[0]?.coverage.observedFrom, null);
    assert.equal(days[0]?.totals.voiceMinutes, 3);
    assert.equal(days[0]?.breakdowns[0]?.client, 'unknown');
    assert.equal(days.at(-1)?.coverage.provisional, true);

    await createMetricsHistoryService({ pool }).scrubVoice(cutoff, asOf);
    assert.equal((await pool.query('SELECT 1 FROM voice_session_samples WHERE stay_id = $1', [desktop])).rowCount, 0);
    assert.equal((await pool.query('SELECT 1 FROM voice_call_events WHERE stay_id = $1', [desktop])).rowCount, 0);
    const mixed = await read('2026-11-15', '2027-02-14');
    assert.deepEqual(mixed[0], { ...day, frozen: true });
    assert.deepEqual(mixed[1], { ...next, frozen: true });
    assert.deepEqual(mixed.at(-1), days.at(-1));
    assert.doesNotMatch(JSON.stringify(mixed[0]), /stay_id|room_id|desktop-stay|browser-stay/);

    await pool.query(`
    INSERT INTO voice_sessions (room_id, client, joined_at, left_at)
    VALUES ('late-stay','browser','2026-11-15T20:00Z','2026-11-15T20:02Z')
  `);
    const [late] = await read('2026-11-15', '2026-11-15');
    assert.deepEqual(late, { ...day, frozen: true, coverage: { ...day.coverage, partial: true, late_records: 1 } });
  }
);

test(
  'quality materializes before the client scrub and legacy scrub commands stay guarded through rollback',
  { skip },
  async (t) => {
    const { pool, databaseUrl, cleanup } = await createTestDatabase(t);
    t.after(cleanup);
    const desktop = await seedQuality(pool);
    const read = qualityReport(pool);
    const voice = createVoiceSessionRepository({ pool });
    const before = await read('2026-11-15', '2026-11-16');
    // An older API's history guard alone cannot authorize either quality scrub.
    await pool.query(
      `
    INSERT INTO metrics_history_guard (as_of, voice_before, activity_before)
    VALUES ($1, '2026-11-15T21:00Z', '2026-11-16')
  `,
      [asOf]
    );
    await rollBackThrough(databaseUrl, migration);
    await assert.rejects(voice.forgetAccountsBefore('2026-11-16'), /Voice quality history has not been materialized/);
    await assert.rejects(
      pool.query('DELETE FROM voice_session_samples WHERE stay_id = $1', [desktop]),
      /Voice quality history/
    );
    await assert.rejects(
      pool.query('DELETE FROM voice_call_events WHERE stay_id = $1', [desktop]),
      /Voice quality history/
    );
    await runMigrations({ databaseUrl, logger: silent });
    await createMetricsHistoryService({ pool }).scrubActivity('2026-11-16', asOf);
    assert.equal(
      (await pool.query('SELECT 1 FROM voice_sessions WHERE id = $1 AND client IS NULL', [desktop])).rowCount,
      1
    );
    assert.equal((await pool.query('SELECT 1 FROM voice_session_samples WHERE stay_id = $1', [desktop])).rowCount, 6);
    const frozen = before.map((day) => ({ ...day, frozen: true }));
    assert.deepEqual(await read('2026-11-15', '2026-11-16'), frozen);

    await rollBackThrough(databaseUrl, migration);
    await assert.rejects(
      kyselyOn(pool)
        .transaction()
        .execute(async (trx) => {
          await trx.deleteFrom('metrics_voice_quality_days').where('day', '=', new Date('2026-11-16')).execute();
          await trx.deleteFrom('voice_session_samples').where('at', '>=', cutoff).execute();
        }),
      /Voice quality history has not been materialized/
    );
    assert.deepEqual(await read('2026-11-15', '2026-11-16'), frozen);
    assert.equal(await voice.forgetRoomsBefore(cutoff), 5);
    assert.deepEqual(await read('2026-11-15', '2026-11-16'), frozen);
  }
);

test('daily quality clips voice time to confirmed admission and loss of presence', { skip }, async (t) => {
  const { pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const trackedStay = {
    room_id: 'tracked-stay',
    client: 'browser',
    media_region: 'moscow',
    metrics_room_kind: 'temporary_main',
    metrics_admission_tracked: true
  };
  await kyselyOn(pool)
    .insertInto('voice_sessions')
    .values([
      {
        ...trackedStay,
        joined_at: new Date('2026-11-15T20:59:50Z'),
        metrics_admitted_at: new Date('2026-11-15T21:00:00Z'),
        metrics_left_at: new Date('2026-11-15T21:04:50Z'),
        left_at: new Date('2026-11-15T21:05:20Z')
      },
      {
        ...trackedStay,
        joined_at: new Date('2026-11-15T22:00:00Z'),
        left_at: new Date('2026-11-15T22:01:00Z')
      }
    ])
    .execute();
  const [beforeAdmission, confirmed] = await qualityReport(pool)('2026-11-15', '2026-11-16');
  assert.ok(beforeAdmission && confirmed);
  assert.equal(confirmed.totals.voiceMinutes, 290 / 60);
  assert.equal(confirmed.breakdowns[0]?.voiceMinutes, 290 / 60);
  assert.equal(confirmed.totals.stays, 1);
  assert.equal(beforeAdmission.totals.stays, 0);
});

test('a scrub defers only stays with incomplete quality dates and protects their samples', { skip }, async (t) => {
  const { pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const guestId = randomUUID();
  await seedQuality(pool);
  await pool.query(
    `
    WITH stay AS (
      INSERT INTO voice_sessions (room_id, guest_id, metrics_room_kind, joined_at, left_at)
      VALUES ('long-meeting', $1, 'meet', '2026-11-15T20:00Z', '2027-02-13T20:00Z') RETURNING id
    )
    INSERT INTO voice_session_samples (stay_id, at, rtt_ms_sum, rtt_polls)
    SELECT id, '2027-02-13T19:59Z', 30, 1 FROM stay;
  `,
    [guestId]
  );
  const service = createMetricsHistoryService({ pool, now: () => +asOf });
  const dryRun = await service.dryRun(cutoff);
  assert.deepEqual(dryRun.scrub, {
    canProceed: true,
    reason: null,
    deferredStays: 1
  });
  assert.equal(await service.scrubVoice(cutoff, asOf), 5);
  const sample = await pool.query<{ stay_id: string }>('SELECT stay_id FROM voice_session_samples');
  assert.equal(sample.rowCount, 1);
  await assert.rejects(
    pool.query('DELETE FROM voice_session_samples WHERE stay_id = $1', [sample.rows[0]?.stay_id]),
    /Voice quality history has not been materialized/
  );
  assert.equal((await pool.query("SELECT 1 FROM metrics_voice_quality_days WHERE day = '2027-02-13'")).rowCount, 0);
  assert.equal(await service.scrubVoice(cutoff, new Date('2027-03-01T00:00:00Z')), 1);
  assert.equal((await pool.query("SELECT 1 FROM metrics_voice_quality_days WHERE day = '2027-02-13'")).rowCount, 1);
  assert.equal((await pool.query('SELECT 1 FROM voice_session_samples')).rowCount, 0);
});

test(
  'a stay without confirmed presence can scrub its call events without freezing extra quality dates',
  { skip },
  async (t) => {
    const { pool, cleanup } = await createTestDatabase(t);
    t.after(cleanup);
    await pool.query(`
    WITH stay AS (
      INSERT INTO voice_sessions (room_id, client, joined_at, left_at, metrics_admission_tracked)
      VALUES ('never-admitted', 'browser', '2027-01-01T12:00Z', '2027-02-18T12:00Z', true) RETURNING id
    )
    INSERT INTO voice_call_events (stay_id, at, kind)
    SELECT id, '2027-02-18T11:00Z', 'screen_on' FROM stay;
  `);
    const service = createMetricsHistoryService({ pool });
    assert.equal(await service.scrubVoice(new Date('2027-01-04T00:00Z'), new Date('2027-03-01T00:00Z')), 1);
    assert.equal((await pool.query("SELECT 1 FROM metrics_voice_quality_days WHERE day >= '2027-02-15'")).rowCount, 0);
    assert.equal((await pool.query('SELECT 1 FROM voice_call_events')).rowCount, 0);
  }
);
