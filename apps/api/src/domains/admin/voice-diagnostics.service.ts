import { ClientKind, CallEventKind } from '@voiceroom/shared/contracts/admin';
import {
  NativeVoiceFallbackReason,
  NativeVoiceOwnerFallbackCause,
  VoiceReceiveEngine
} from '@voiceroom/shared/contracts/admission';
import { CALL_FEEDBACK_RATINGS, CALL_FEEDBACK_TAGS, type CallFeedbackTag } from '@voiceroom/shared/contracts/feedback';
import {
  RetainedVoiceMeasurements,
  RetainedVoiceShadow,
  VOICE_DIAGNOSTICS_LIMITS,
  VoiceDiagnosticsDesktopBuild,
  type VoiceDiagnosticsPreview,
  type VoiceDiagnosticsQuery,
  type VoiceDiagnosticsReport
} from '@voiceroom/shared/contracts/voice-diagnostics';
import { Value } from 'typebox/value';
import type { Database } from '../../platform/db/kysely.ts';
import { codeOf } from '../../platform/error-code.ts';
import { DomainError } from '../../platform/http/domain-error.ts';
import type { StaffCheck } from '../staff/staff-check.ts';
import type { ReportGate } from './metrics-report-gate.service.ts';
import { readVoiceDiagnostics } from './voice-diagnostics.repository.ts';

type Read = Awaited<ReturnType<typeof readVoiceDiagnostics>>;
type Build = { result: Read; asOf: Date };
type Evidence = Extract<Read, { status: 'available' }>;
type Sections = VoiceDiagnosticsReport['sections'];
type Minute = Evidence['minutes'][number];
type Sample = Sections['samples'][number];
type Coverage = VoiceDiagnosticsReport['coverage'];
const limits = VOICE_DIAGNOSTICS_LIMITS;
const allowedTags: ReadonlySet<string> = new Set(CALL_FEEDBACK_TAGS);
const isTag = (tag: string): tag is CallFeedbackTag => allowedTags.has(tag);
const nonnegative = (value: number | null): number | null =>
  value !== null && Number.isFinite(value) && value >= 0 ? value : null;

function minuteEvidence(row: Minute, participant: string, ref: string, minuteOffsetMs: number): Sample {
  const heard = (
    packets: number,
    lostPackets: number,
    concealedSamples: number,
    gaps: number,
    worstPct: number | null,
    worstWindowGaps: number
  ) =>
    packets > 0 || lostPackets > 0 || concealedSamples > 0 || gaps > 0 || worstPct !== null || worstWindowGaps > 0
      ? {
          packets,
          lostPackets,
          concealedSamples,
          gaps,
          worstWindowConcealedPct: nonnegative(worstPct),
          worstWindowGaps
        }
      : null;
  const capture = {
    contextMs: row.mic_context_ms,
    expectedMs: row.mic_expected_ms,
    deliveredMs: row.mic_delivered_ms,
    reopens: row.mic_reopens,
    replacements: row.mic_replacements
  };
  const { transport } = row;
  return {
    ref,
    participant,
    minuteOffsetMs,
    ...(Value.Check(RetainedVoiceMeasurements, row.diagnostics) && { measurements: row.diagnostics }),
    ...(Value.Check(RetainedVoiceShadow, row.shadow) && { shadow: row.shadow }),
    receiveEngine: Value.Check(VoiceReceiveEngine, row.receive_engine) ? row.receive_engine : null,
    polls: {
      good: row.polls_good,
      unstable: row.polls_unstable,
      bad: row.polls_bad,
      hearsBadly: row.polls_hears_badly,
      heardBadly: row.polls_heard_badly,
      delay: row.polls_delay
    },
    audio: {
      inbound: heard(
        row.heard_packets,
        row.heard_lost,
        row.heard_concealed,
        row.heard_gaps,
        row.heard_worst_concealed_pct,
        row.heard_worst_gaps
      ),
      outboundAsHeard: heard(
        row.heard_by_packets,
        row.heard_by_lost,
        row.heard_by_concealed,
        row.heard_by_gaps,
        row.heard_by_worst_concealed_pct,
        row.heard_by_worst_gaps
      )
    },
    network: {
      rttSumMs: row.rtt_polls > 0 ? nonnegative(row.rtt_ms_sum) : null,
      rttPolls: row.rtt_polls,
      uplinkPackets: row.uplink_packets,
      uplinkLostPackets: row.uplink_lost,
      transport: transport === 'udp' || transport === 'tcp' || transport === 'relay' ? transport : null
    },
    capture: Object.values(capture).some((value) => value > 0) ? capture : null,
    playout: {
      bufferDelaySumMs: row.jitter_buffer_polls > 0 ? nonnegative(row.jitter_buffer_ms_sum) : null,
      bufferDelayPolls: row.jitter_buffer_polls,
      synthesizedPct: nonnegative(row.playout_synthesized_pct),
      events: nonnegative(row.playout_events)
    }
  };
}

function reportOf(read: Evidence, asOf: Date): VoiceDiagnosticsReport {
  const durationMs = read.ended.getTime() - read.started.getTime();
  const offset = (at: Date) => at.getTime() - read.started.getTime();
  const kept = read.stays.slice(0, limits.participants);
  const aliases = new Map(kept.map(({ id }, index) => [id, `P${index + 1}`]));
  const participants = kept.map((stay, index) => ({
    alias: `P${index + 1}`,
    joinedOffsetMs: offset(stay.joined_at),
    leftOffsetMs: offset(stay.left_at),
    client: Value.Check(ClientKind, stay.client) ? stay.client : null,
    desktopBuild: Value.Check(VoiceDiagnosticsDesktopBuild, stay.desktop_version) ? stay.desktop_version : null
  }));
  const feedback = read.feedback.flatMap(({ answer, match, stayId }, index): Sections['feedback'] => {
    const { rating } = answer;
    const context =
      stayId && rating === 'bad'
        ? read.context.find((item) => item.feedbackId === answer.id && item.stayId === stayId)?.context
        : undefined;
    if (rating !== CALL_FEEDBACK_RATINGS[0] && rating !== CALL_FEEDBACK_RATINGS[1]) return [];
    return [
      {
        ref: `F${index + 1}`,
        atOffsetMs: offset(answer.created_at),
        rating,
        tags: [...new Set(answer.tags.filter(isTag))],
        match,
        participant: stayId ? (aliases.get(stayId) ?? null) : null,
        ...(context && { context }),
        selected: answer.id === read.selectedId
      }
    ];
  });
  const events = read.events.slice(0, limits.events).flatMap((event, index): Sections['events'] => {
    const participant = aliases.get(event.stay_id);
    if (!participant || !Value.Check(CallEventKind, event.kind)) return [];
    return [
      {
        ref: `E${index + 1}`,
        participant,
        atOffsetMs: offset(event.at),
        kind: event.kind,
        nativeFallback: event.kind === 'native_fallback' ? exportedReason(event.native_fallback_reason) : null
      }
    ];
  });
  const samples = read.minutes
    .slice(0, limits.samples)
    .sort((a, b) => a.at.getTime() - b.at.getTime() || a.stay_id.localeCompare(b.stay_id))
    .flatMap((row, index) => {
      const participant = aliases.get(row.stay_id);
      return participant ? [minuteEvidence(row, participant, `M${index + 1}`, offset(row.at))] : [];
    });
  const server = read.snapshots.slice(0, limits.server).map((snapshot, index) => {
    const cpu = [snapshot.sfu_cpu_pct, snapshot.sfu2_cpu_pct].flatMap((value) => nonnegative(value) ?? []);
    return {
      ref: `S${index + 1}`,
      atOffsetMs: offset(snapshot.at),
      voiceRooms: snapshot.voice_rooms,
      eventLoopP99Ms: snapshot.event_loop_p99_ms,
      maxReportedMediaCpuPct: cpu.length ? Math.max(...cpu) : null
    };
  });

  const warningRows = samples.filter((row) => row.polls.bad > 0 || row.polls.unstable > 0);
  const negative = feedback.filter(({ rating }) => rating === 'bad');
  const affected = new Set(warningRows.map(({ participant }) => participant));
  const observedBounds = (hasSignal: (row: Sample) => boolean) => {
    const observed = samples.filter(hasSignal);
    const first = observed[0];
    const last = observed.at(-1);
    if (!first || !last) return null;
    return {
      fromOffsetMs: Math.max(0, first.minuteOffsetMs),
      toOffsetMs: Math.min(durationMs, last.minuteOffsetMs + 60_000)
    };
  };

  const available: Coverage['available'] = ['participants'];
  const truncated: Coverage['truncated'] = [];
  const omissions: Coverage['omissions'] = [
    'raw_logs',
    'exact_poll_timing',
    'media_node_assignment',
    'deployment_history',
    'personal_history'
  ];
  const desktopBuilds = [...new Set(participants.flatMap(({ desktopBuild }) => desktopBuild ?? []))].sort();
  if (desktopBuilds.length) available.push('releases');
  if (participants.some(({ desktopBuild }) => desktopBuild === null)) omissions.push('peer_builds');
  if (read.comparison.status === 'available') available.push('comparison');
  else omissions.push('other_rooms');
  if (feedback.some((item) => item.context)) available.push('context');
  if (samples.some((item) => item.measurements)) available.push('measurements');
  if (samples.some((item) => item.shadow)) available.push('shadow');
  const sections = { feedback, events, samples, server };
  for (const section of ['feedback', 'events', 'samples', 'server'] as const) {
    if (sections[section].length) available.push(section);
    else omissions.push(section);
  }
  if (read.stays.length > limits.participants) truncated.push('participants');
  if (read.feedbackTruncated) truncated.push('feedback');
  if (read.events.length > limits.events) truncated.push('events');
  if (read.minutes.length > limits.samples) truncated.push('samples');
  if (read.snapshots.length > limits.server) truncated.push('server');

  return {
    ok: true,
    meta: {
      schemaVersion: 1,
      policyVersion: 'retained-voice-evidence-v1',
      generatedAt: asOf.toISOString(),
      startedAt: read.started.toISOString(),
      endedAt: read.ended.toISOString(),
      lookup: read.selectedId ? 'feedback' : 'call'
    },
    coverage: {
      inbound: observedBounds((row) => row.audio.inbound !== null),
      outboundAsHeard: observedBounds((row) => row.audio.outboundAsHeard !== null),
      uplink: observedBounds((row) => row.network.uplinkPackets > 0 || row.network.uplinkLostPackets > 0),
      minuteRows: samples.length,
      feedbackMatch: read.selectedId ? 'unique' : 'not_requested',
      available,
      truncated,
      omissions
    },
    summary: {
      negativeFeedback: negative.length,
      telemetryWarnings: warningRows.length,
      scope: affected.size > 1 ? 'multiple_stays' : affected.size === 1 ? 'one_stay' : 'undetermined',
      recovery: 'undetermined',
      evidence: [
        ...negative.slice(0, 6),
        ...warningRows.slice(0, 6),
        ...events
          .filter(({ kind }) => kind === 'native_fallback' || kind === 'cpu_critical' || kind === 'relief')
          .slice(0, 4)
      ].map(({ ref }) => ref)
    },
    sections: {
      participants,
      ...sections,
      comparison: { otherRooms: read.comparison, personal: { status: 'unavailable', reason: 'not_in_scope' } },
      releases: {
        source: 'client_reported',
        desktopBuilds,
        deployments: { status: 'unavailable', reason: 'not_collected' }
      }
    }
  };
}

// The export's schema is closed and older admin tabs validate it, so an owner cause leaves as the
// nearest reason they know. The call page shows the precise one.
const EXPORTED_CAUSES: Record<NativeVoiceOwnerFallbackCause, NativeVoiceFallbackReason> = {
  capture_failed: 'update_failed',
  capture_interrupted: 'update_failed',
  media_failed: 'update_failed',
  output_lost: 'unsupported_output',
  ownership_lost: 'admission_revoked',
  processing_failed: 'update_failed',
  realtime_disconnected: 'transport_disconnected',
  renewal_failed: 'admission_refused',
  snapshot_failed: 'update_failed'
};
function exportedReason(stored: string | null): NativeVoiceFallbackReason | null {
  if (Value.Check(NativeVoiceFallbackReason, stored)) return stored;
  return Value.Check(NativeVoiceOwnerFallbackCause, stored) ? EXPORTED_CAUSES[stored] : null;
}

export function createVoiceDiagnosticsService({
  staff,
  database,
  gate,
  liveSince,
  audit,
  now = Date.now
}: {
  staff: StaffCheck;
  database: () => Database;
  gate: ReportGate<Build>;
  liveSince: (roomId: string) => number | null;
  audit: (input: {
    actor: string;
    scope: 'call' | 'feedback';
    reference: string;
    preview: boolean;
    at: string;
  }) => void;
  now?: () => number;
}) {
  async function requireAccess(actor: string) {
    const [rooms, stats] = await Promise.all([staff.can(actor, 'rooms.view'), staff.can(actor, 'stats.view')]);
    if (!rooms || !stats) throw new DomainError('platform_admin_required', 403, 'Voice diagnostics access required');
  }

  return async function diagnostics(
    actor: string,
    query: VoiceDiagnosticsQuery
  ): Promise<VoiceDiagnosticsReport | VoiceDiagnosticsPreview> {
    const scope = 'callId' in query ? 'call' : 'feedback';
    const reference = 'callId' in query ? query.callId : query.feedbackId;
    await requireAccess(actor);
    audit({ actor, scope, reference, preview: query.preview === 'true', at: new Date(now()).toISOString() });
    const { result, asOf } = await gate(`${actor}/${scope}/${reference}`, async () => {
      await requireAccess(actor);
      const asOf = new Date(now());
      try {
        return { result: await readVoiceDiagnostics(database(), query, asOf, liveSince), asOf };
      } catch (error) {
        if (codeOf(error) === '57014') throw new DomainError('internal_error', 503, 'Voice diagnostics read timed out');
        throw error;
      }
    });
    await requireAccess(actor);
    if (result.status === 'ambiguous')
      throw new DomainError('invalid_request', 409, 'Feedback matches more than one possible stay');
    if (result.status !== 'available' || (liveSince(result.roomId) ?? Infinity) <= result.ended.getTime()) {
      throw new DomainError('not_found', 404, 'Finished call diagnostics unavailable');
    }
    const { sections, ...preview } = reportOf(result, asOf);
    return query.preview === 'true' ? preview : { ...preview, sections };
  };
}
