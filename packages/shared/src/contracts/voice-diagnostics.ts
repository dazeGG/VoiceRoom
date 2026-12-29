import { Type, type Static } from 'typebox';
import { CallEventKind, ClientKind } from './admin.ts';
import { NativeVoiceFallbackReason, VoiceReceiveEngine } from './admission.ts';
import { CallFeedbackContext, CALL_FEEDBACK_RATINGS, CALL_FEEDBACK_TAGS } from './feedback.ts';
import { Nullable } from './http.ts';

const Ref = Type.String({ pattern: '^[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$' });
const PreviewFlag = Type.Optional(Type.Literal('true'));
export const VoiceDiagnosticsQuery = Type.Union([
  Type.Object({ callId: Ref, preview: PreviewFlag }, { additionalProperties: false }),
  Type.Object({ feedbackId: Ref, preview: PreviewFlag }, { additionalProperties: false })
]);
export type VoiceDiagnosticsQuery = Static<typeof VoiceDiagnosticsQuery>;

export const VOICE_DIAGNOSTICS_LIMITS = {
  participants: 64,
  feedback: 32,
  events: 128,
  samples: 160,
  server: 24
} as const;
export const VoiceDiagnosticsDesktopBuild = Type.String({ pattern: '^[0-9]{1,4}\\.[0-9]{1,4}\\.[0-9]{1,4}$' });

const utc = Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$' });
const count = Type.Integer({ minimum: 0 });
const measurement = Type.Number({ minimum: 0 });
const alias = Type.String({ pattern: '^P[1-9][0-9]*$' });
const evidence = Type.String({ pattern: '^[EFMS][1-9][0-9]*$' });
const closed = { additionalProperties: false } as const;
const unavailable = Type.Object(
  {
    status: Type.Literal('unavailable'),
    reason: Type.Enum(['not_in_scope', 'not_collected', 'insufficient_data', 'read_failed', 'limit_exceeded'] as const)
  },
  closed
);
const bounds = Type.Object({ fromOffsetMs: count, toOffsetMs: count }, closed);

const participant = Type.Object(
  {
    alias,
    joinedOffsetMs: count,
    leftOffsetMs: count,
    client: Nullable(ClientKind),
    desktopBuild: Nullable(VoiceDiagnosticsDesktopBuild)
  },
  closed
);

const feedback = Type.Object(
  {
    ref: evidence,
    atOffsetMs: count,
    rating: Type.Enum(CALL_FEEDBACK_RATINGS),
    tags: Type.Array(Type.Enum(CALL_FEEDBACK_TAGS), { maxItems: CALL_FEEDBACK_TAGS.length }),
    match: Type.Enum(['unique', 'room_time_only', 'ambiguous'] as const),
    participant: Nullable(alias),
    context: Type.Optional(CallFeedbackContext),
    selected: Type.Boolean()
  },
  closed
);

const event = Type.Object(
  {
    ref: evidence,
    participant: alias,
    atOffsetMs: count,
    kind: CallEventKind,
    nativeFallback: Nullable(NativeVoiceFallbackReason)
  },
  closed
);

// These are legacy retained minute counters. The two directions are receiver
// observations. Outbound receiver evidence does not measure the sender's uplink.
const heard = Type.Object(
  {
    packets: count,
    lostPackets: count,
    // Concealment samples use a 48 kHz clock. The legacy speech estimate uses
    // 960 samples per observed packet, which is not the decoded-audio duration.
    concealedSamples: count,
    gaps: count,
    worstWindowConcealedPct: Nullable(measurement),
    worstWindowGaps: count
  },
  closed
);

// Reject unknown properties at every level before copying retained JSON into an export.
const signalTotal = Type.Optional(Type.Object({ sum: measurement, polls: count }, closed));
const audioTotals = Type.Optional(
  Type.Object(
    {
      measured: count,
      discontinuous: count,
      signals: Type.Object(
        {
          receivedSamples: signalTotal,
          concealedSamples: signalTotal,
          silentConcealedSamples: signalTotal,
          concealmentEvents: signalTotal,
          discardedPackets: signalTotal,
          acceleratedSamples: signalTotal,
          deceleratedSamples: signalTotal,
          actualDelaySampleSeconds: signalTotal,
          actualDelayEmittedSamples: signalTotal,
          targetDelaySampleSeconds: signalTotal,
          targetDelayEmittedSamples: signalTotal
        },
        closed
      )
    },
    closed
  )
);
const engine = Type.Optional(
  Type.Object(
    {
      elapsedMs: measurement,
      continuity: Type.Object({ continuous: count, baseline: count, gap: count, 'engine-switch': count }, closed),
      microphone: audioTotals,
      screen: audioTotals,
      native: audioTotals,
      nativeHeard: Type.Optional(
        Type.Object({ polls: count, playedSamples: count, concealedSamples: count, events: count }, closed)
      ),
      browserOutput: Type.Optional(
        Type.Object({ totalSeconds: measurement, synthesizedSeconds: measurement, events: count, polls: count }, closed)
      )
    },
    closed
  )
);
export const RetainedVoiceMeasurements = Type.Object(
  {
    version: Type.Literal(1),
    byEngine: Type.Object({ browser: engine, native: engine }, closed)
  },
  closed
);
const watchLevels = Type.Object({ good: count, unstable: count, bad: count }, closed);
const RetainedSpeechWatch = Type.Object(
  {
    version: Type.Literal(1),
    ticks: count,
    unstable: count,
    bad: count,
    vanished: count,
    peakShortMs: count,
    peakLongMs: count,
    hearsBadly: count,
    heardBadly: count,
    compared: Type.Object({ good: watchLevels, unstable: watchLevels, bad: watchLevels }, closed)
  },
  closed
);
export const RetainedVoiceShadow = Type.Object(
  {
    version: Type.Literal(1),
    observed: count,
    estimated: count,
    unknown: count,
    anomalous: count,
    candidate: count,
    paired: count,
    both: count,
    legacyOnly: count,
    candidateOnly: count,
    peakConcealedMs: count,
    truncated: Type.Boolean(),
    episodes: Type.Array(
      Type.Object(
        {
          signal: Type.Enum(['speech', 'delay', 'capture', 'output'] as const),
          firstMs: count,
          lastMs: count,
          observations: count,
          continued: Type.Boolean()
        },
        closed
      ),
      { maxItems: 12 }
    ),
    watch: Type.Optional(RetainedSpeechWatch)
  },
  closed
);

const sample = Type.Object(
  {
    ref: evidence,
    participant: alias,
    // Buckets can begin before the participant joined. Poll timestamps are unavailable.
    minuteOffsetMs: Type.Integer(),
    measurements: Type.Optional(RetainedVoiceMeasurements),
    shadow: Type.Optional(RetainedVoiceShadow),
    receiveEngine: Nullable(VoiceReceiveEngine),
    polls: Type.Object(
      { good: count, unstable: count, bad: count, hearsBadly: count, heardBadly: count, delay: count },
      closed
    ),
    audio: Type.Object({ inbound: Nullable(heard), outboundAsHeard: Nullable(heard) }, closed),
    network: Type.Object(
      {
        rttSumMs: Nullable(measurement),
        rttPolls: count,
        uplinkPackets: count,
        uplinkLostPackets: count,
        transport: Nullable(Type.Enum(['udp', 'tcp', 'relay'] as const))
      },
      closed
    ),
    capture: Nullable(
      Type.Object(
        {
          contextMs: count,
          expectedMs: count,
          deliveredMs: count,
          reopens: count,
          replacements: count
        },
        closed
      )
    ),
    playout: Type.Object(
      {
        bufferDelaySumMs: Nullable(measurement),
        bufferDelayPolls: count,
        synthesizedPct: Nullable(measurement),
        events: Nullable(count)
      },
      closed
    )
  },
  closed
);

const server = Type.Object(
  {
    ref: evidence,
    atOffsetMs: count,
    voiceRooms: count,
    eventLoopP99Ms: measurement,
    maxReportedMediaCpuPct: Nullable(measurement)
  },
  closed
);
const otherRooms = Type.Object(
  {
    status: Type.Literal('available'),
    // Distinct other ordinary rooms with retained reporting minute rows in the
    // target interval. This is a contemporaneous cohort, without build matching.
    roomCount: count,
    minuteRows: count,
    rowsWithBadPolls: count
  },
  closed
);

const metadata = {
  ok: Type.Literal(true),
  meta: Type.Object(
    {
      schemaVersion: Type.Literal(1),
      policyVersion: Type.Literal('retained-voice-evidence-v1'),
      generatedAt: utc,
      startedAt: utc,
      endedAt: utc,
      lookup: Type.Enum(['call', 'feedback'] as const)
    },
    closed
  ),
  coverage: Type.Object(
    {
      // Bounds cover buckets with retained observations, not continuous audio.
      inbound: Nullable(bounds),
      outboundAsHeard: Nullable(bounds),
      uplink: Nullable(bounds),
      minuteRows: count,
      feedbackMatch: Type.Enum(['unique', 'not_requested'] as const),
      available: Type.Array(
        Type.Enum([
          'participants',
          'feedback',
          'events',
          'samples',
          'server',
          'comparison',
          'releases',
          'context',
          'measurements',
          'shadow'
        ] as const)
      ),
      truncated: Type.Array(Type.Enum(['participants', 'feedback', 'events', 'samples', 'server'] as const)),
      omissions: Type.Array(
        Type.Enum([
          'raw_logs',
          'exact_poll_timing',
          'media_node_assignment',
          'deployment_history',
          'personal_history',
          'peer_builds',
          'feedback',
          'events',
          'samples',
          'server',
          'other_rooms'
        ] as const)
      )
    },
    closed
  ),
  summary: Type.Object(
    {
      // Both counts describe the included evidence. Consult coverage.truncated
      // before comparing them. Warnings count minute rows, not distinct incidents.
      negativeFeedback: count,
      telemetryWarnings: count,
      scope: Type.Enum(['one_stay', 'multiple_stays', 'undetermined'] as const),
      recovery: Type.Literal('undetermined'),
      evidence: Type.Array(evidence, { maxItems: 16 })
    },
    closed
  )
};

/** Counts and availability for a pre-download check. */
export const VoiceDiagnosticsPreview = Type.Object(metadata, closed);
export type VoiceDiagnosticsPreview = Static<typeof VoiceDiagnosticsPreview>;

/** Only explicitly listed, report-local evidence can appear in the export. */
export const VoiceDiagnosticsReport = Type.Object(
  {
    ...metadata,
    sections: Type.Object(
      {
        participants: Type.Array(participant, { maxItems: VOICE_DIAGNOSTICS_LIMITS.participants }),
        feedback: Type.Array(feedback, { maxItems: VOICE_DIAGNOSTICS_LIMITS.feedback }),
        events: Type.Array(event, { maxItems: VOICE_DIAGNOSTICS_LIMITS.events }),
        samples: Type.Array(sample, { maxItems: VOICE_DIAGNOSTICS_LIMITS.samples }),
        server: Type.Array(server, { maxItems: VOICE_DIAGNOSTICS_LIMITS.server }),
        comparison: Type.Object({ otherRooms: Type.Union([otherRooms, unavailable]), personal: unavailable }, closed),
        releases: Type.Object(
          {
            source: Type.Literal('client_reported'),
            desktopBuilds: Type.Array(VoiceDiagnosticsDesktopBuild, {
              maxItems: VOICE_DIAGNOSTICS_LIMITS.participants
            }),
            deployments: unavailable
          },
          closed
        )
      },
      closed
    )
  },
  closed
);
export type VoiceDiagnosticsReport = Static<typeof VoiceDiagnosticsReport>;
