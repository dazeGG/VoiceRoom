// Finished stays in a room's voice, kept for usage numbers and, while they
// still carry their room, the admin panel's room history. The only writer of
// voice_sessions (the account deletion purge aside).
//
// A stay says who and where from without an IP address or a city: the address
// only yields its keyed hash (see DescribeAddress), which tells addresses apart
// for bans and quotas; the city is shown for people in voice now, never kept.
// Its voice minutes (voice_session_samples) are written with it.

import crypto from 'node:crypto';
import { sql } from 'kysely';
import type pg from 'pg';
import type { ClientKind } from '@voiceroom/shared/contracts/admin';
import type { NativeVoiceFailureReason } from '@voiceroom/shared/contracts/admission';
import type { DesktopProcessType } from '@voiceroom/shared/contracts/desktop-telemetry';
import type { CpuPressure, ProcessingRelief, RoomMediaRegion, VoiceCause } from '@voiceroom/shared/contracts/rooms';
import type {
  AppWindowState,
  JoinTiming,
  NativeHeardPoll,
  PlayoutPoll,
  VoiceReceiveEngine,
  VoiceTransport
} from '@voiceroom/shared/contracts/realtime';
import type { HeardCounts } from '@voiceroom/shared/voice-quality';
import type { ShadowMinute } from '@voiceroom/shared/voice-shadow';
import { kyselyOn, type Database } from '../../platform/db/kysely.ts';
import { classifyHistoryRoom } from './room-classification.policy.ts';
import type { VoiceMinuteDiagnostics } from '../../realtime/voice-diagnostics.ts';

/** One minute of a stay's voice, summed by the server from its stats polls (realtime/voice-track.ts). */
export type VoiceMinuteSample = {
  /** The minute's start. */
  at: number;
  /** The peer's own polls by the verdict it was given at each. */
  polls: { good: number; unstable: number; bad: number };
  /** Why those polls were not good; absent while none was. */
  causes?: Record<VoiceCause, number> | undefined;
  /** What the peer heard of every speaker, and what its listeners heard of it. */
  heard: HeardCounts;
  heardBy: HeardCounts;
  /** The worst window of any one speaker on each side, which the sums above water down; absent with too little speech. */
  worstHeard?: WorstWindow | undefined;
  worstHeardBy?: WorstWindow | undefined;
  rttMsSum: number;
  rttPolls: number;
  jitterBufferMsSum: number;
  jitterBufferPolls: number;
  uplink: { packets: number; lost: number };
  /** How its microphone reached the encoder; all zero while it was muted or the browser did not say. */
  mic: { expectedMs: number; deliveredMs: number; contextMs: number; reopens: number; replacements: number };
  /** The latest the minute saw. */
  transport: VoiceTransport | null;
  /** The latest explicit receive engine within the minute. */
  receiveEngine?: VoiceReceiveEngine | undefined;
  nativeHeard?: NativeHeardPoll | undefined;
  diagnostics?: VoiceMinuteDiagnostics | undefined;
  /** How its computer did, summed like the rest; absent while its client said nothing of it. */
  cpu?: MinuteCpu | undefined;
  memory?: MinuteMemory | undefined;
  windowPolls?: Record<AppWindowState, number> | undefined;
  playout?: PlayoutPoll | undefined;
  shadow?: ShadowMinute | undefined;
};

/** The most of a minute's windows of one speaker: each number is the highest it saw, not always of the same window. */
export type WorstWindow = { concealedPct: number; gaps: number };

export type MinuteCpu = {
  appPctSum: number;
  systemPctSum: number;
  /** The polls behind the two sums. */
  polls: number;
  /** The highest pressure the minute saw. */
  pressureMax: CpuPressure | null;
  /** The lighter noise suppression was on. */
  relieved: boolean;
};

export type MemoryAggregate = { mbSum: number; mbMax: number; polls: number };
export type MinuteMemory = MemoryAggregate & { byType?: Partial<Record<DesktopProcessType, MemoryAggregate>> };

/** What the stay's seat did that the stay itself does not say (voice_call_events). */
export type StayEventKind = 'screen_on' | 'screen_off' | 'camera_on' | 'camera_off' | 'cpu_critical' | 'relieved_ns';
export type StayEvent = { at: number } & (
  | { kind: StayEventKind }
  | { kind: 'relief'; reliefKind: ProcessingRelief['kind']; outcome: ProcessingRelief['outcome'] }
  | { kind: 'native_fallback'; reason: NativeVoiceFailureReason; code?: string }
);

export type FinishedVoiceSession = {
  roomId: string;
  /** The kind of the room; null when the roster never learnt it. */
  roomKind?: 'main' | 'widget' | null;
  roomIsStatic?: boolean | undefined;
  /** The room's media assignment when this stay ended. */
  mediaRegion?: RoomMediaRegion;
  /** The call changed its media assignment before this stay ended. */
  mediaSwitched?: boolean;
  /** The account, or null for a guest. */
  userId: string | null;
  /** The name a guest gave; null for an account. */
  guestName: string | null;
  /** A guest's lasting browser id; null when it sent none. */
  guestId: string | null;
  /** Random browser/application installation id, independent of the account. */
  clientId?: string | null;
  client: ClientKind | null;
  desktopVersion?: string | null;
  /** The system and browser the socket named; empty when it named none. */
  os: string;
  browser: string;
  /** The address the seat came from, in memory only. */
  ip: string;
  joinedAt: number;
  admittedAt?: number;
  admissionTracked?: boolean;
  leftAt: number;
  metricsLeftAt?: number;
  metricsPresenceGaps?: readonly (readonly [number, number])[];
  /** Its voice, minute by minute; none when it sent no stats. */
  minutes?: readonly VoiceMinuteSample[];
  events?: readonly StayEvent[];
  /** How its join went; absent when its client did not say. */
  joinTiming?: JoinTiming | undefined;
};

/** What a stay keeps of its address: its keyed hash (lib/ip-key.ts) and its city. */
export type DescribeAddress = (ip: string) => Promise<{ ipKey: string | null; location: string }>;

const NO_ORIGIN: DescribeAddress = () => Promise.resolve({ ipKey: null, location: '' });

export function createVoiceSessionRepository({
  pool,
  describeAddress = NO_ORIGIN
}: {
  pool: pg.Pool;
  describeAddress?: DescribeAddress | undefined;
}) {
  const db = kyselyOn(pool);

  async function recordSessions(sessions: FinishedVoiceSession[]): Promise<void> {
    if (sessions.length === 0) return;
    const origins = await Promise.all(sessions.map((session) => describeAddress(session.ip)));
    // The ids are made here so the minutes find their stay without trusting the order rows come back in.
    const ids = sessions.map(() => crypto.randomUUID());
    const classifications = new Map(
      sessions.map((session) => [
        session.roomId,
        classifyHistoryRoom(session.roomKind ?? null, session.roomIsStatic ?? null)
      ])
    );
    const unclassified = [...classifications].filter(([, kind]) => kind === null).map(([room]) => room);
    await db.transaction().execute(async (trx) => {
      if (unclassified.length) {
        const rooms = await trx
          .selectFrom('rooms')
          .select(['id', 'kind', 'is_static'])
          .where('id', 'in', unclassified)
          .execute();
        for (const room of rooms) classifications.set(room.id, classifyHistoryRoom(room.kind, room.is_static));
      }
      await trx
        .insertInto('voice_sessions')
        .values(
          sessions.map((session, index) => ({
            id: ids[index],
            room_id: session.roomId,
            room_kind: session.roomKind ?? null,
            metrics_room_kind: classifications.get(session.roomId) ?? null,
            media_region: session.mediaRegion ?? null,
            media_switched: session.mediaSwitched ?? null,
            user_id: session.userId,
            guest_name: session.userId ? null : session.guestName,
            guest_id: (!session.userId && session.guestId) || null,
            client_id: session.clientId || (!session.userId && session.guestId) || null,
            client: session.client,
            desktop_version: session.desktopVersion ?? null,
            os: session.os || null,
            browser: session.browser || null,
            ip_key: origins[index]?.ipKey ?? null,
            joined_at: new Date(session.joinedAt),
            metrics_admission_tracked: session.admissionTracked ?? false,
            metrics_admitted_at: session.admittedAt === undefined ? null : new Date(session.admittedAt),
            metrics_presence_gaps: session.metricsPresenceGaps?.length
              ? JSON.stringify(session.metricsPresenceGaps)
              : null,
            left_at: new Date(Math.max(session.leftAt, session.joinedAt)),
            metrics_left_at:
              session.metricsLeftAt === undefined
                ? null
                : new Date(
                    Math.min(session.leftAt, Math.max(session.metricsLeftAt, session.admittedAt ?? session.joinedAt))
                  ),
            join_timing: session.joinTiming ? JSON.stringify(session.joinTiming) : null
          }))
        )
        .execute();
      const samples = sessions.flatMap((session, index) =>
        (session.minutes ?? []).map((minute) => sampleRow(ids[index] ?? '', minute))
      );
      for (let start = 0; start < samples.length; start += SAMPLE_BATCH) {
        await trx
          .insertInto('voice_session_samples')
          .values(samples.slice(start, start + SAMPLE_BATCH))
          .execute();
      }
      const events = sessions.flatMap((session, index) =>
        (session.events ?? []).map((event) => ({
          stay_id: ids[index] ?? '',
          at: new Date(event.at),
          kind: event.kind,
          relief_kind: event.kind === 'relief' ? event.reliefKind : null,
          relief_outcome: event.kind === 'relief' ? event.outcome : null,
          native_fallback_reason: event.kind === 'native_fallback' ? event.reason : null,
          native_fallback_code: event.kind === 'native_fallback' ? (event.code ?? null) : null
        }))
      );
      for (let start = 0; start < events.length; start += SAMPLE_BATCH) {
        await trx
          .insertInto('voice_call_events')
          .values(events.slice(start, start + SAMPLE_BATCH))
          .execute();
      }
    });
  }

  return Object.freeze({
    recordSessions,
    forgetRoomsBefore: (cutoff: Date) => db.transaction().execute((trx) => forgetRoomsBefore(trx, cutoff)),
    forgetAccountsBefore: (cutoffDay: string) => forgetAccountsBefore(db, cutoffDay)
  });
}

/** Clears a stay's room and guest detail after the history has been materialized. */
export async function forgetRoomsBefore(trx: Database, cutoff: Date): Promise<number> {
  const eligible = trx
    .selectFrom('voice_sessions')
    .select('id')
    .where('room_id', 'is not', null)
    .where('joined_at', '<', cutoff);
  await trx.deleteFrom('voice_call_events').where('stay_id', 'in', eligible).execute();
  await trx.deleteFrom('voice_session_samples').where('stay_id', 'in', eligible).execute();
  const result = await trx
    .updateTable('voice_sessions')
    .set({
      room_id: null,
      guest_name: null,
      guest_id: null,
      client_id: null,
      ip_key: null,
      location: null,
      network: null,
      join_timing: null
    })
    .where('id', 'in', eligible)
    .executeTakeFirst();
  return Number(result.numUpdatedRows);
}

/**
 * Stays that began before the Moscow midnight of `cutoffDay` (YYYY-MM-DD)
 * stop saying whose they were and from what device: only the time is left.
 * Counted first by admin-stats rollUp; answers how many changed.
 */
export async function forgetAccountsBefore(db: Database, cutoffDay: string): Promise<number> {
  const result = await db
    .updateTable('voice_sessions')
    .set({ user_id: null, client: null, os: null, browser: null, desktop_version: null })
    .where('joined_at', '<', sql<Date>`(${cutoffDay}::date)::timestamp AT TIME ZONE 'Europe/Moscow'`)
    .where((eb) =>
      eb.or([
        eb('user_id', 'is not', null),
        eb('client', 'is not', null),
        eb('os', 'is not', null),
        eb('browser', 'is not', null),
        eb('desktop_version', 'is not', null)
      ])
    )
    .executeTakeFirst();
  return Number(result.numUpdatedRows);
}

export async function eraseGuestVoiceSessions(db: Database, guestId: string): Promise<number> {
  const result = await db
    .deleteFrom('voice_sessions')
    .where('guest_id', '=', guestId)
    .where('user_id', 'is', null)
    .executeTakeFirst();
  return Number(result.numDeletedRows);
}

export async function clearLateVoiceSessions(db: Database): Promise<void> {
  await db
    .updateTable('voice_sessions')
    .set({ metrics_late: false, metrics_quality_late: false })
    .where('metrics_late', '=', true)
    .execute();
}

export async function clearLateConversionStays(db: Database): Promise<void> {
  await db
    .updateTable('voice_sessions')
    .set({ metrics_conversion_late: false })
    .where('metrics_conversion_late', '=', true)
    .execute();
}

export type VoiceSessionRepository = ReturnType<typeof createVoiceSessionRepository>;

// Keep a long call's minute inserts well under PostgreSQL's 65535 parameters per statement.
const SAMPLE_BATCH = 1000;

// The columns are 4-byte integers; a client's counts are bounded per poll, not per minute.
const int = (value: number) => Math.min(Math.max(0, Math.round(value)), 2_147_483_647);

function sampleRow(stayId: string, minute: VoiceMinuteSample) {
  const { memory, windowPolls, playout } = minute;
  return {
    stay_id: stayId,
    at: new Date(minute.at),
    shadow: minute.shadow ?? null,
    polls_good: int(minute.polls.good),
    polls_unstable: int(minute.polls.unstable),
    polls_bad: int(minute.polls.bad),
    polls_heard_badly: int(minute.causes?.heard_badly ?? 0),
    polls_hears_badly: int(minute.causes?.hears_badly ?? 0),
    polls_delay: int(minute.causes?.delay ?? 0),
    heard_worst_concealed_pct: minute.worstHeard?.concealedPct ?? null,
    heard_worst_gaps: int(minute.worstHeard?.gaps ?? 0),
    heard_by_worst_concealed_pct: minute.worstHeardBy?.concealedPct ?? null,
    heard_by_worst_gaps: int(minute.worstHeardBy?.gaps ?? 0),
    heard_packets: int(minute.heard.packets),
    heard_lost: int(minute.heard.lost),
    heard_concealed: int(minute.heard.concealedSamples),
    heard_gaps: int(minute.heard.gaps),
    heard_by_packets: int(minute.heardBy.packets),
    heard_by_lost: int(minute.heardBy.lost),
    heard_by_concealed: int(minute.heardBy.concealedSamples),
    heard_by_gaps: int(minute.heardBy.gaps),
    rtt_ms_sum: minute.rttMsSum,
    rtt_polls: int(minute.rttPolls),
    jitter_buffer_ms_sum: minute.jitterBufferMsSum,
    jitter_buffer_polls: int(minute.jitterBufferPolls),
    uplink_packets: int(minute.uplink.packets),
    uplink_lost: int(minute.uplink.lost),
    mic_expected_ms: int(minute.mic.expectedMs),
    mic_delivered_ms: int(minute.mic.deliveredMs),
    mic_context_ms: int(minute.mic.contextMs),
    mic_reopens: int(minute.mic.reopens),
    mic_replacements: int(minute.mic.replacements),
    transport: minute.transport,
    receive_engine: minute.receiveEngine ?? null,
    native_heard_concealed: minute.nativeHeard ? int(minute.nativeHeard.concealedSamples) : null,
    native_heard_gaps: minute.nativeHeard ? int(minute.nativeHeard.gaps) : null,
    diagnostics: minute.diagnostics ?? null,
    cpu_app_pct_sum: minute.cpu?.appPctSum ?? 0,
    cpu_system_pct_sum: minute.cpu?.systemPctSum ?? 0,
    cpu_polls: int(minute.cpu?.polls ?? 0),
    cpu_pressure_max: minute.cpu?.pressureMax ?? null,
    cpu_relieved: minute.cpu?.relieved ?? false,
    memory_total_mb_sum: memory?.mbSum ?? null,
    memory_total_mb_max: memory?.mbMax ?? null,
    memory_polls: memory ? int(memory.polls) : null,
    memory_by_type: memory?.byType ?? null,
    window_visible_polls: windowPolls ? int(windowPolls.visible) : null,
    window_hidden_polls: windowPolls ? int(windowPolls.hidden) : null,
    window_covered_polls: windowPolls ? int(windowPolls.covered) : null,
    playout_synthesized_pct:
      playout && playout.totalSeconds > 0 ? (playout.synthesizedSeconds / playout.totalSeconds) * 100 : null,
    playout_events: playout ? int(playout.events) : null
  };
}
