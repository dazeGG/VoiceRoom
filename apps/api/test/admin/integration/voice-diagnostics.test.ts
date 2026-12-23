import { newShadowMinute } from '@voiceroom/shared/voice-shadow';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { VoiceDiagnosticsPreview, VoiceDiagnosticsReport } from '@voiceroom/shared/contracts/voice-diagnostics';
import { Value } from 'typebox/value';
import { hashPassword } from '../../../src/lib/password.ts';
import { cookieFrom, registerAccount, request, startApiServer } from '../../fakes/server-process.ts';
import { staffCookie } from '../../staff-session.ts';

const skip = !process.env.TEST_DATABASE_URL;
const PATH = '/api/admin/voice-diagnostics';
const DAY = 86_400_000;

test('staff voice diagnostics bounds evidence, checks permissions and refuses unsafe matches', { skip }, async (t) => {
  const { socketPath, databaseUrl, beforeCleanup, logs } = await startApiServer(t, {
    prefix: 'voice-diagnostics-',
    readyTimeoutMs: 60_000,
    env: { AUTH_RATE_LIMIT: '0', LOG_LEVEL: 'info' }
  });
  const db = new Pool({ connectionString: databaseUrl });
  beforeCleanup(() => db.end());
  const login = async (name: string, role: 'admin' | 'moderator') => {
    const id = randomUUID();
    await db.query('insert into users (id, login, display_name, password_hash, staff_role) values ($1,$2,$3,$4,$5)', [
      id,
      name,
      name,
      await hashPassword('password123'),
      role
    ]);
    const main = cookieFrom(
      (
        await request(socketPath, {
          method: 'POST',
          pathname: '/api/auth/login',
          body: { login: name, password: 'password123' }
        })
      ).setCookie
    );
    const staff = await staffCookie(socketPath, main);
    assert.ok(staff);
    return { id, main, staff };
  };
  const admin = await login('reporter', 'admin');
  const moderator = await login('moderator', 'moderator');
  const ordinary = await registerAccount(socketPath, 'listener');
  const start = Math.floor((Date.now() - DAY) / 60_000) * 60_000;
  const from = (ms: number) => new Date(start + ms);
  const room = 'report-target';
  const guest = randomUUID();
  const stay = async (
    roomId: string | null,
    joined: number,
    left: number,
    guestId: string | null = null,
    build: string | null = null
  ) => {
    const id = randomUUID();
    await db.query(
      `insert into voice_sessions (id, room_id, room_kind, metrics_room_kind, joined_at, left_at,
        guest_id, guest_name, client, desktop_version, ip_key, location)
       values ($1,$2,'main','temporary_main',$3,$4,$5,'PRIVATE_NAME','desktop_app',$6,'PRIVATE_ADDRESS','PRIVATE_CITY')`,
      [id, roomId, from(joined), from(left), guestId, build]
    );
    return id;
  };
  const answer = async (roomId: string, at: number, guestId: string | null) => {
    const id = randomUUID();
    await db.query(
      `insert into call_feedback (id, room_id, created_at, guest_id, rating, tags, comment, duration_s, peers, platform)
       values ($1,$2,$3,$4,'bad','{poor_sound,PRIVATE_TAG}','PRIVATE_COMMENT',180,2,'browser')`,
      [id, roomId, from(at), guestId]
    );
    return id;
  };
  const callId = await stay(room, 0, 180_000, guest, '1.2.3');
  const otherStay = await stay(room, 30_000, 240_000, randomUUID(), 'PRIVATE_BUILD');
  const feedbackId = await answer(room, 250_000, guest);
  await db.query(
    `insert into voice_session_samples (stay_id, at, polls_bad, polls_heard_badly, heard_by_packets,
      heard_by_concealed, uplink_packets, uplink_lost, receive_engine)
     values ($1,$2,2,2,120,960,100,2,'native')`,
    [callId, from(60_000)]
  );
  await db.query(
    `insert into voice_session_samples (stay_id, at, polls_good, heard_packets)
     values ($1,$2,10,140)`,
    [otherStay, from(120_000)]
  );
  const attachment = {
    version: 1,
    overflow: false,
    polls: [{ beforeEndMs: 1000, receiveEngine: 'browser', rttMs: 45, jitterBufferMs: null, uplink: null, mic: null }]
  };
  await db.query(
    "insert into call_feedback_context (feedback_id,stay_id,expires_at,context) values ($1,$2,now()+interval '1 day',$3)",
    [feedbackId, callId, attachment]
  );
  const measurements = {
    version: 1,
    byEngine: { native: { elapsedMs: 3000, continuity: { continuous: 1, baseline: 0, gap: 0, 'engine-switch': 0 } } }
  };
  await db.query('update voice_session_samples set shadow=$2, diagnostics=$3 where stay_id=$1', [
    callId,
    newShadowMinute(),
    measurements
  ]);
  await db.query('update voice_session_samples set shadow=$2, diagnostics=$3 where stay_id=$1', [
    otherStay,
    { ...newShadowMinute(), name: 'PRIVATE_1' },
    { ...measurements, ip: 'PRIVATE_2' }
  ]);
  await db.query(`insert into voice_call_events (stay_id, at, kind) values ($1,$2,'cpu_critical')`, [
    callId,
    from(60_000)
  ]);
  await db.query('insert into system_snapshots (at, voice_rooms, event_loop_p99_ms) values ($1,4,12)', [from(60_000)]);

  for (let index = 0; index < 3; index += 1) {
    const peerStay = await stay(`comparison-room-${index}`, 10_000, 180_000);
    await db.query('insert into voice_session_samples (stay_id, at, polls_good) values ($1,$2,8)', [
      peerStay,
      from(60_000)
    ]);
  }
  const ask = (query: string, cookie = admin.staff) => request(socketPath, { pathname: `${PATH}?${query}`, cookie });
  assert.equal((await ask(`callId=${callId}`, admin.main)).status, 401);
  assert.equal((await ask(`callId=${callId}`, ordinary)).status, 403);
  assert.equal((await ask(`callId=${callId}`, moderator.staff)).status, 403);
  for (const bad of [
    '',
    'callId=wrong',
    `callId=${callId}&roomId=${room}`,
    `callId=${callId}&feedbackId=${feedbackId}`,
    `callId=${callId}&callId=${callId}`
  ]) {
    assert.equal((await ask(bad)).status, 400);
  }

  const response = await request(
    socketPath,
    { pathname: `${PATH}?callId=${callId}`, cookie: admin.staff },
    VoiceDiagnosticsReport
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['referrer-policy'], 'no-referrer');
  const report = response.body;
  assert.equal(report.meta.startedAt, from(0).toISOString());
  assert.equal(report.meta.endedAt, from(240_000).toISOString());
  assert.deepEqual(report.summary, {
    negativeFeedback: 1,
    telemetryWarnings: 1,
    scope: 'one_stay',
    recovery: 'undetermined',
    evidence: ['F1', 'M1', 'E1']
  });
  assert.equal(report.sections.feedback[0]?.participant, 'P1');
  assert.deepEqual(report.sections.feedback[0]?.context, attachment);
  assert.deepEqual(report.sections.samples[0]?.shadow, newShadowMinute());
  assert.deepEqual(report.sections.samples[0]?.measurements, measurements);
  assert.equal(report.sections.samples[1]?.shadow, undefined);
  assert.equal(report.sections.samples[1]?.measurements, undefined);
  assert.deepEqual(report.sections.feedback[0]?.tags, ['poor_sound']);
  assert.deepEqual(report.sections.releases.desktopBuilds, ['1.2.3']);
  assert.deepEqual(report.sections.comparison.otherRooms, {
    status: 'available',
    roomCount: 3,
    minuteRows: 3,
    rowsWithBadPolls: 0
  });
  assert.equal(report.sections.samples[0]?.audio.outboundAsHeard?.concealedSamples, 960);
  assert.deepEqual(report.coverage.inbound, { fromOffsetMs: 120_000, toOffsetMs: 180_000 });
  assert.ok(report.coverage.omissions.includes('raw_logs'));
  const payload = JSON.stringify(report);
  for (const forbidden of [guest, room, callId, otherStay, feedbackId, 'PRIVATE_', 'comparison-room-']) {
    assert.ok(!payload.includes(forbidden));
  }
  assert.match(logs.stdout, /"evt":"staff\.voice_diagnostics_read"/);
  assert.ok(!logs.stdout.includes('PRIVATE_COMMENT'));

  const preview = await request(
    socketPath,
    { pathname: `${PATH}?feedbackId=${feedbackId}&preview=true`, cookie: admin.staff },
    VoiceDiagnosticsPreview
  );
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.body.coverage.available, report.coverage.available);
  assert.ok(!('sections' in preview.body));
  const byFeedback = await ask(`feedbackId=${feedbackId}`);
  assert.ok(Value.Check(VoiceDiagnosticsReport, byFeedback.body));
  assert.equal(byFeedback.body.sections.feedback[0]?.selected, true);

  await stay('duration-mismatch', 0, 60_000, guest);
  const mismatch = await answer('duration-mismatch', 70_000, guest);
  assert.equal((await ask(`feedbackId=${mismatch}`, (await login('durationreviewer', 'admin')).staff)).status, 404);
  const fakeRoomAnswer = await answer('comparison-room-1', 170_000, guest);
  assert.equal((await ask(`feedbackId=${fakeRoomAnswer}`)).status, 404);
  await stay(room, 270_000, 360_000, guest);
  const repeat = await answer(room, 370_000, guest);
  assert.equal((await ask(`feedbackId=${repeat}`)).status, 409);

  await db.query(
    `insert into rooms (id, kind, is_static, widget_chat_enabled) values ('private-call','call',false,false)`
  );
  const privateStay = await stay('private-call', 0, 60_000, guest);
  const privateAnswer = await answer('private-call', 90_000, guest);
  assert.equal((await ask(`callId=${privateStay}`)).status, 404);
  assert.equal((await ask(`feedbackId=${privateAnswer}`)).status, 404);
  const erased = await stay(null, 0, 60_000, guest);
  assert.equal((await ask(`callId=${erased}`)).status, 404);
  const expired = await stay('old-report-room', -92 * DAY, -92 * DAY + 60_000);
  assert.equal((await ask(`callId=${expired}`)).status, 404);

  const large = await stay('oversized-report', 0, 200 * 60_000);
  await db.query(
    `insert into voice_session_samples (stay_id, at, polls_good, polls_bad)
     select $1, $2::timestamptz + n * interval '1 minute', 1, case when n = 190 then 2 else 0 end
     from generate_series(0, 199) n`,
    [large, from(0)]
  );
  const bounded = await ask(`callId=${large}`);
  assert.ok(Value.Check(VoiceDiagnosticsReport, bounded.body));
  assert.equal(bounded.body.sections.samples.length, 160);
  assert.deepEqual(bounded.body.coverage.truncated, ['samples']);
  assert.equal(bounded.body.summary.telemetryWarnings, 1, 'includes a late anomaly before quiet rows');
  assert.deepEqual(bounded.body.sections.comparison.otherRooms, {
    status: 'available',
    roomCount: 4,
    minuteRows: 5,
    rowsWithBadPolls: 1
  });

  const detailed = await stay('detailed-report', 0, 120_000);
  await db.query(
    `insert into voice_session_samples (stay_id, at, polls_unstable, rtt_polls, rtt_ms_sum, transport,
      mic_context_ms, jitter_buffer_polls, jitter_buffer_ms_sum, receive_engine)
     values ($1,$2,1,4,200,'udp',3000,4,160,'browser'), ($1,$3,0,0,0,null,0,0,0,null)`,
    [detailed, from(30_000), from(90_000)]
  );
  await db.query(
    `insert into voice_call_events (stay_id, at, kind, native_fallback_reason)
     values ($1,$2,'native_fallback','admission_unreachable'), ($1,$3,'cpu_critical',null),
       ($1,$4,'native_fallback','output_lost')`,
    [detailed, from(40_000), from(50_000), from(55_000)]
  );
  await db.query('insert into system_snapshots (at, voice_rooms, event_loop_p99_ms, sfu_cpu_pct) values ($1,1,5,37)', [
    from(30_000)
  ]);
  const detailedReport = await request(
    socketPath,
    { pathname: `${PATH}?callId=${detailed}`, cookie: (await login('detailreviewer', 'admin')).staff },
    VoiceDiagnosticsReport
  );
  assert.equal(detailedReport.status, 200);
  const [rich, plain] = detailedReport.body.sections.samples;
  assert.equal(rich?.receiveEngine, 'browser');
  assert.equal(rich?.network.rttSumMs, 200);
  assert.equal(rich?.network.transport, 'udp');
  assert.equal(rich?.capture?.contextMs, 3000);
  assert.equal(rich?.playout.bufferDelaySumMs, 160);
  assert.equal(plain?.network.rttSumMs, null);
  assert.equal(plain?.network.transport, null);
  assert.equal(plain?.capture, null);
  assert.equal(plain?.playout.bufferDelaySumMs, null);
  assert.deepEqual(
    detailedReport.body.sections.events.map(({ kind, nativeFallback }) => [kind, nativeFallback]),
    [
      ['native_fallback', 'admission_unreachable'],
      ['cpu_critical', null],
      // An owner cause leaves the export as the nearest reason an older admin tab accepts.
      ['native_fallback', 'unsupported_output']
    ]
  );
  assert.ok(detailedReport.body.sections.server.some(({ maxReportedMediaCpuPct }) => maxReportedMediaCpuPct === 37));
  assert.ok(!JSON.stringify(detailedReport.body).includes('PRIVATE_'));

  const missing = await stay('missing-report-data', -180_000, -60_000);
  const missingReport = await ask(`callId=${missing}`);
  assert.ok(Value.Check(VoiceDiagnosticsReport, missingReport.body));
  assert.deepEqual(missingReport.body.coverage.available, ['participants']);
  assert.equal(missingReport.body.coverage.inbound, null);
  assert.deepEqual(missingReport.body.sections.comparison.otherRooms, {
    status: 'unavailable',
    reason: 'insufficient_data'
  });

  await db.query(`update users set staff_role = 'moderator' where id = $1`, [admin.id]);
  assert.equal((await ask(`callId=${callId}`)).status, 403, 'rechecks permissions after preview');
  const limited = await ask(`callId=${callId}`);
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers['retry-after']) > 0);
});
