import { consistentFeedbackDuration, readFeedbackContext } from '../feedback/call-feedback.repository.ts';
import { sql } from 'kysely';
import { VOICE_HISTORY_KEEP_DAYS } from '@voiceroom/shared/contracts/admin';
import { VOICE_DIAGNOSTICS_LIMITS, type VoiceDiagnosticsQuery } from '@voiceroom/shared/contracts/voice-diagnostics';
import type { Database } from '../../platform/db/kysely.ts';
import { codeOf } from '../../platform/error-code.ts';
import { earlierVoiceEnd, FEEDBACK_AFTER_CALL_MS, feedbackUntil, voiceCallNumber } from './call-boundaries.policy.ts';

const limits = VOICE_DIAGNOSTICS_LIMITS;
const MINUTE_MS = 60_000;
const MAX_COMPARISON_STAYS = 256;
const MIN_COMPARISON_ROOMS = 3;

function eligibleStays(db: Database) {
  return db
    .selectFrom('voice_sessions')
    .where('room_id', 'is not', null)
    .where('room_id', '!=', '')
    .where('room_id', 'not in', db.selectFrom('rooms').select('id').where('kind', 'in', ['call', 'meet']))
    .where((eb) => eb.or([eb('room_kind', 'is', null), eb('room_kind', 'in', ['main', 'widget'])]))
    .where((eb) =>
      eb.or([
        eb('metrics_room_kind', 'is', null),
        eb('metrics_room_kind', 'in', ['static_main', 'temporary_main', 'widget'])
      ])
    );
}

function roomCalls(db: Database, roomId: string, asOf: Date) {
  return db
    .with('ordered', () =>
      eligibleStays(db)
        .select(['id', 'room_id', 'joined_at', 'left_at', earlierVoiceEnd])
        .where('room_id', '=', roomId)
        .where('left_at', '<=', asOf)
    )
    .with('numbered', (qb) =>
      qb.selectFrom('ordered').select(['id', 'room_id', 'joined_at', 'left_at', voiceCallNumber])
    )
    .with('grouped_calls', (qb) =>
      qb
        .selectFrom('numbered')
        .select([
          sql<string>`(array_agg(id order by joined_at, id))[1]`.as('id'),
          sql<Date>`min(joined_at)`.as('started_at'),
          sql<Date>`max(left_at)`.as('ended_at'),
          sql<Date | null>`lead(min(joined_at)) over (order by min(joined_at))`.as('next_started_at')
        ])
        .groupBy('call_no')
    )
    .selectFrom('grouped_calls')
    .selectAll();
}

function feedbackRows(db: Database) {
  return db
    .selectFrom('call_feedback as f')
    .select(['f.id', 'f.room_id', 'f.created_at', 'f.duration_s', 'f.rating', 'f.tags', 'f.user_id', 'f.guest_id'])
    .where('f.room_id', 'not in', db.selectFrom('rooms').select('id').where('kind', 'in', ['call', 'meet']));
}

async function findCall(db: Database, query: VoiceDiagnosticsQuery, asOf: Date, cutoff: Date) {
  if ('callId' in query) {
    const anchor = await eligibleStays(db)
      .select('room_id')
      .where('id', '=', query.callId)
      .where('joined_at', '>=', cutoff)
      .where('left_at', '<=', asOf)
      .executeTakeFirst();
    if (!anchor?.room_id) return;
    const call = await roomCalls(db, anchor.room_id, asOf).where('id', '=', query.callId).executeTakeFirst();
    if (call) return { call, roomId: anchor.room_id, selected: null };
    return;
  }

  const selected = await feedbackRows(db)
    .where('f.id', '=', query.feedbackId)
    .where('f.created_at', '>=', cutoff)
    .where('f.created_at', '<=', asOf)
    .executeTakeFirst();
  if (!selected) return;
  const call = await roomCalls(db, selected.room_id, asOf)
    .where('started_at', '<=', selected.created_at)
    .where('ended_at', '>', new Date(selected.created_at.getTime() - FEEDBACK_AFTER_CALL_MS))
    .orderBy('started_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (call && call.started_at >= cutoff) return { call, roomId: selected.room_id, selected };
}

function callStays(db: Database, roomId: string, from: Date, to: Date) {
  return eligibleStays(db)
    .select(['id', 'joined_at', 'left_at', 'user_id', 'guest_id', 'client', 'desktop_version'])
    .where('room_id', '=', roomId)
    .where('joined_at', '>=', from)
    .where('left_at', '<=', to)
    .orderBy('joined_at')
    .orderBy('id')
    .limit(limits.participants + 1)
    .execute();
}

type Stay = Awaited<ReturnType<typeof callStays>>[number];
type DiagnosticFeedbackRow = Awaited<ReturnType<ReturnType<typeof feedbackRows>['execute']>>[number];

function sameAuthor(answer: DiagnosticFeedbackRow, stay: Pick<Stay, 'user_id' | 'guest_id'>) {
  return answer.user_id
    ? stay.user_id === answer.user_id
    : answer.guest_id !== null && stay.user_id === null && stay.guest_id === answer.guest_id;
}

async function matchFeedback(db: Database, answers: DiagnosticFeedbackRow[], stays: Stay[], started: Date) {
  const first = answers[0];
  if (!first) return [];
  // A recent earlier stay by the same author makes the intended call ambiguous.
  const earlier = await eligibleStays(db)
    .select(['user_id', 'guest_id', 'left_at'])
    .where('room_id', '=', first.room_id)
    .where('left_at', '<', started)
    .where('left_at', '>', new Date(first.created_at.getTime() - FEEDBACK_AFTER_CALL_MS))
    .orderBy('left_at', 'desc')
    .orderBy('id')
    .limit(limits.participants + 1)
    .execute();
  return answers.map((answer) => {
    if (!answer.user_id && !answer.guest_id) return { answer, match: 'room_time_only' as const, stayId: null };
    const candidates = stays.filter((stay) => stay.left_at <= answer.created_at && sameAuthor(answer, stay));
    const earlierAuthor =
      earlier.length > limits.participants ||
      earlier.some(
        (stay) =>
          stay.left_at.getTime() > answer.created_at.getTime() - FEEDBACK_AFTER_CALL_MS && sameAuthor(answer, stay)
      );
    if (earlierAuthor || candidates.length > 1 || stays.length > limits.participants) {
      return { answer, match: 'ambiguous' as const, stayId: null };
    }
    const candidate = candidates[0];
    if (candidate && consistentFeedbackDuration(candidate.joined_at, candidate.left_at, answer.duration_s))
      return { answer, match: 'unique' as const, stayId: candidate.id };
    // Keep room-time observations without attributing them to a person. A known
    // author missing from the call cannot be used to resolve a feedback link.
    return { answer, match: 'room_time_only' as const, stayId: null };
  });
}

function samples(db: Database, stayIds: string[], started: Date, ended: Date, cutoff: Date) {
  const firstMinute = new Date(Math.max(Math.floor(started.getTime() / MINUTE_MS) * MINUTE_MS, cutoff.getTime()));
  return db
    .selectFrom('voice_session_samples')
    .select([
      'stay_id',
      'at',
      'receive_engine',
      'shadow',
      'diagnostics',
      'polls_good',
      'polls_unstable',
      'polls_bad',
      'polls_hears_badly',
      'polls_heard_badly',
      'polls_delay',
      'heard_packets',
      'heard_lost',
      'heard_concealed',
      'heard_gaps',
      'heard_worst_concealed_pct',
      'heard_worst_gaps',
      'heard_by_packets',
      'heard_by_lost',
      'heard_by_concealed',
      'heard_by_gaps',
      'heard_by_worst_concealed_pct',
      'heard_by_worst_gaps',
      'rtt_ms_sum',
      'rtt_polls',
      'uplink_packets',
      'uplink_lost',
      'transport',
      'mic_context_ms',
      'mic_expected_ms',
      'mic_delivered_ms',
      'mic_reopens',
      'mic_replacements',
      'jitter_buffer_ms_sum',
      'jitter_buffer_polls',
      'playout_synthesized_pct',
      'playout_events'
    ])
    .where('stay_id', 'in', stayIds)
    .where('at', '>=', firstMinute)
    .where('at', '<=', ended)
    .orderBy(sql`case when polls_bad + polls_unstable > 0 or mic_reopens > 0 or playout_events > 0 then 0 else 1 end`)
    .orderBy('at')
    .orderBy('stay_id')
    .limit(limits.samples + 1)
    .execute();
}

async function roomComparison(db: Database, roomId: string, started: Date, ended: Date, asOf: Date) {
  const stays = await eligibleStays(db)
    .select(['id', 'room_id'])
    .where('room_id', '!=', roomId)
    .where('joined_at', '<', ended)
    .where('left_at', '>', started)
    .where('left_at', '<=', asOf)
    .orderBy('joined_at', 'desc')
    .orderBy('id')
    .limit(MAX_COMPARISON_STAYS + 1)
    .execute();
  if (stays.length > MAX_COMPARISON_STAYS) return { status: 'unavailable', reason: 'limit_exceeded' } as const;
  if (new Set(stays.map((stay) => stay.room_id)).size < MIN_COMPARISON_ROOMS) {
    return { status: 'unavailable', reason: 'insufficient_data' } as const;
  }
  const rows = await db
    .selectFrom('voice_session_samples as m')
    .innerJoin('voice_sessions as s', 's.id', 'm.stay_id')
    .select([
      sql<string>`count(distinct s.room_id)`.as('rooms'),
      (eb) => eb.fn.countAll<string>().as('minutes'),
      sql<string>`count(*) filter (where m.polls_bad > 0)`.as('bad')
    ])
    .where(
      'm.stay_id',
      'in',
      stays.map((stay) => stay.id)
    )
    .where('m.at', '>=', started)
    .where('m.at', '<', ended)
    .where(sql<boolean>`m.polls_good + m.polls_unstable + m.polls_bad > 0`)
    .executeTakeFirstOrThrow();
  if (Number(rows.rooms) < MIN_COMPARISON_ROOMS) return { status: 'unavailable', reason: 'insufficient_data' } as const;
  return {
    status: 'available',
    roomCount: Number(rows.rooms),
    minuteRows: Number(rows.minutes),
    rowsWithBadPolls: Number(rows.bad)
  } as const;
}

export async function readVoiceDiagnostics(
  db: Database,
  query: VoiceDiagnosticsQuery,
  asOf: Date,
  liveSince: (roomId: string) => number | null
) {
  const cutoff = new Date(asOf.getTime() - VOICE_HISTORY_KEEP_DAYS * 24 * 60 * MINUTE_MS);
  const trx = await db.startTransaction().setIsolationLevel('repeatable read').setAccessMode('read only').execute();
  try {
    await sql`SET LOCAL statement_timeout = '1500ms'`.execute(trx);
    const result = await read();
    await trx.commit().execute();
    return result;
  } catch (error) {
    await trx.rollback().execute();
    throw error;
  }

  async function read() {
    const scope = await findCall(trx, query, asOf, cutoff);
    if (!scope) return { status: 'unavailable' } as const;
    const {
      call: { started_at: started, ended_at: ended, next_started_at: next },
      roomId,
      selected
    } = scope;
    const live = liveSince(roomId);
    if (live !== null && live <= ended.getTime()) return { status: 'unavailable' } as const;
    const nextStart = Math.min(next?.getTime() ?? Infinity, live ?? Infinity);
    const until = new Date(feedbackUntil(ended.getTime(), Number.isFinite(nextStart) ? nextStart : null));
    if (selected && selected.created_at >= until) return { status: 'unavailable' } as const;

    const stays = await callStays(trx, roomId, started, ended);
    const stayIds = stays.slice(0, limits.participants).map(({ id }) => id);
    if (stayIds.length === 0) return { status: 'unavailable' } as const;
    const answers = await feedbackRows(trx)
      .where('f.room_id', '=', roomId)
      .where('f.created_at', '>=', started)
      .where('f.created_at', '<', until)
      .where('f.created_at', '<=', asOf)
      .orderBy('f.created_at')
      .orderBy('f.id')
      .limit(limits.feedback + 1)
      .execute();
    const chosen = answers.slice(0, limits.feedback);
    if (selected && !chosen.some((answer) => answer.id === selected.id))
      chosen.splice(limits.feedback - 1, 1, selected);
    const feedback = await matchFeedback(trx, chosen, stays, started);
    if (selected) {
      const match = feedback.find(({ answer }) => answer.id === selected.id)?.match;
      if (match !== 'unique') return { status: match === 'ambiguous' ? 'ambiguous' : 'unavailable' } as const;
    }
    const events = await trx
      .selectFrom('voice_call_events')
      .select(['stay_id', 'kind', 'at', 'native_fallback_reason'])
      .where('stay_id', 'in', stayIds)
      .where('at', '>=', started)
      .where('at', '<=', ended)
      .orderBy('at')
      .orderBy('stay_id')
      .orderBy('kind')
      .orderBy('native_fallback_reason')
      .limit(limits.events + 1)
      .execute();
    const context = await readFeedbackContext(trx, stayIds, asOf.getTime());
    const minutes = await samples(trx, stayIds, started, ended, cutoff);

    const snapshots = await trx
      .selectFrom('system_snapshots')
      .select(['at', 'voice_rooms', 'event_loop_p99_ms', 'sfu_cpu_pct', 'sfu2_cpu_pct'])
      .where('at', '>=', started)
      .where('at', '<=', ended)
      .orderBy('at')
      .limit(limits.server + 1)
      .execute();
    const savepoint = await trx.savepoint('voice_diagnostics_comparison').execute();
    let comparison: Awaited<ReturnType<typeof roomComparison>> | { status: 'unavailable'; reason: 'read_failed' };
    try {
      comparison = await roomComparison(savepoint, roomId, started, ended, asOf);
      await savepoint.releaseSavepoint('voice_diagnostics_comparison').execute();
    } catch (error) {
      await savepoint.rollbackToSavepoint('voice_diagnostics_comparison').execute();
      if (codeOf(error) !== '57014') throw error;
      comparison = { status: 'unavailable', reason: 'read_failed' };
    }
    return {
      status: 'available',
      roomId,
      started,
      ended,
      selectedId: selected?.id ?? null,
      stays,
      feedback,
      context,
      feedbackTruncated: answers.length > limits.feedback,
      events,
      minutes,
      snapshots,
      comparison
    } as const;
  }
}
