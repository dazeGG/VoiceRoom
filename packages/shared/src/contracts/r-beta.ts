import { Type, type Static } from 'typebox';
import { Nullable } from './http.ts';

// VoiceRoom R is the native Windows client in closed beta. Two separate things live here:
// an invitation shown to a signed-in person or a guest, and anonymous daily statistics R sends.
// They must never be joined: statistics carry no account, no session and no address.

const strict = { additionalProperties: false };
const Version = Type.String({ maxLength: 32, pattern: '^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$' });

/**
 * GET /api/r-beta: whether to show this person the invitation to the closed test.
 * `invite`, `gain` and `download` are frozen for tabs still running web 1.15.
 */
export const RBetaInvitation = Type.Object({
  ok: Type.Literal(true),
  apply: Type.Boolean(),
  invite: Type.Boolean(),
  /** How many times less R takes, as the testers' median. Null while there is no honest number: promise nothing. */
  gain: Type.Object({
    voiceCpu: Nullable(Type.Number({ minimum: 1 })),
    streamCpu: Nullable(Type.Number({ minimum: 1 })),
    /** Memory of R in a call, MB. */
    voiceMemoryMb: Nullable(Type.Number({ minimum: 1 })),
    streamMemoryMb: Nullable(Type.Number({ minimum: 1 }))
  }),
  download: Nullable(Type.Object({ version: Version, url: Type.String(), size: Type.Integer({ minimum: 1 }) }))
});
export type RBetaInvitation = Static<typeof RBetaInvitation>;

export const R_STATISTICS_KEEP_DAYS = 90;

const Name = Type.String({ minLength: 1, maxLength: 128 });
const Percent = Type.Number({ minimum: 0, maximum: 100 });
const Mb = Type.Number({ minimum: 0, maximum: 1_048_576 });
const Minutes = Type.Integer({ minimum: 0, maximum: 1_440 });
const Count = Type.Integer({ minimum: 0, maximum: 10_000 });

const Load = Type.Object({ minutes: Minutes, cpuMedian: Percent, cpuP95: Percent, memoryMedianMb: Mb }, strict);

/** One kind of stream sent that day: the same encoder, size and frame rate asked for. */
const Stream = Type.Object(
  {
    minutes: Minutes,
    /** Name of the encoder as Windows gives it, or 'libvpx'. */
    encoder: Name,
    hardware: Type.Boolean(),
    width: Type.Integer({ minimum: 1, maximum: 16_384 }),
    height: Type.Integer({ minimum: 1, maximum: 16_384 }),
    fpsAsked: Type.Integer({ minimum: 1, maximum: 240 }),
    fpsMedian: Type.Number({ minimum: 0, maximum: 240 })
  },
  strict
);

/**
 * POST /api/metrics/r, without cookies or authorization. One report for one finished day of use.
 * `id` is random, made on the computer and replaced every calendar month.
 */
export const RStatisticsReport = Type.Object(
  {
    v: Type.Literal(1),
    id: Type.String({ pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' }),
    /** The local calendar day the report is about. */
    day: Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' }),
    app: Version,
    windows: Type.String({ maxLength: 32, pattern: '^\\d+\\.\\d+\\.\\d+(?:\\.\\d+)?$' }),
    cpu: Type.Object({ name: Name, threads: Type.Integer({ minimum: 1, maximum: 1_024 }) }, strict),
    memoryGb: Type.Integer({ minimum: 1, maximum: 4_096 }),
    gpus: Type.Array(Name, { maxItems: 8 }),
    launches: Count,
    /** Previous runs that did not end by themselves, and freezes of the window. */
    uncleanEnds: Count,
    freezes: Count,
    voice: Type.Optional(Load),
    stream: Type.Optional(Load),
    streams: Type.Optional(Type.Array(Stream, { maxItems: 16 })),
    /** Times a hardware encoder failed and the next one or the processor took over. */
    encoderFallbacks: Count
  },
  strict
);
export type RStatisticsReport = Static<typeof RStatisticsReport>;

const Total = Type.Integer({ minimum: 0 });
const Share = Type.Object({ name: Type.String(), ids: Total });
const LoadSummary = Type.Object({
  reports: Total,
  cpuMedian: Nullable(Type.Number({ minimum: 0 })),
  memoryMedianMb: Nullable(Type.Number({ minimum: 0 }))
});

/**
 * GET /api/admin/metrics/r: the reports of a range of days, for staff. It reads
 * only reports still kept one by one (R_STATISTICS_KEEP_DAYS).
 */
export const RStatisticsSummary = Type.Object({
  ok: Type.Literal(true),
  from: Type.String(),
  to: Type.String(),
  reports: Total,
  /** Distinct ids; one computer has a new one every calendar month. */
  ids: Total,
  versions: Type.Array(Share),
  cpus: Type.Array(Share),
  gpus: Type.Array(Share),
  voice: LoadSummary,
  stream: LoadSummary,
  encoders: Type.Array(
    Type.Object({
      encoder: Type.String(),
      hardware: Type.Boolean(),
      ids: Total,
      minutes: Total,
      /** The median of the reported median frame rates. */
      fpsMedian: Type.Number({ minimum: 0 })
    })
  ),
  /** Share of stream minutes sent by a hardware encoder; null without streams. */
  hardwareShare: Nullable(Type.Number({ minimum: 0, maximum: 1 })),
  uncleanEnds: Total,
  freezes: Total,
  encoderFallbacks: Total
});
export type RStatisticsSummary = Static<typeof RStatisticsSummary>;
