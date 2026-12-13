import { Type, type Static } from 'typebox';
import { Nullable } from './http.ts';

export const DESKTOP_PROCESS_TYPES = [
  'Browser',
  'Tab',
  'Utility',
  'Zygote',
  'Sandbox helper',
  'GPU',
  'Pepper Plugin',
  'Pepper Plugin Broker',
  'Unknown'
] as const;
export type DesktopProcessType = (typeof DESKTOP_PROCESS_TYPES)[number];

export const DESKTOP_MEMORY_MAX_MB = 1_048_576;
const MemoryMb = Type.Number({ minimum: 0, maximum: DESKTOP_MEMORY_MAX_MB });

/** Electron working-set totals in MB (1024 KB), with a fixed set of process scopes. */
export const DesktopMemory = Type.Object(
  {
    totalMb: MemoryMb,
    byType: Type.Optional(
      Type.Partial(Type.Record(Type.Enum(DESKTOP_PROCESS_TYPES), MemoryMb), {
        additionalProperties: false,
        minProperties: 1
      })
    )
  },
  { additionalProperties: false }
);
export type DesktopMemory = Static<typeof DesktopMemory>;

export const DESKTOP_STARTUP_MARKS = [
  'appReadyMs',
  'mainWindowCreatedMs',
  'mainWindowReadyToShowMs',
  'appDidFinishLoadMs'
] as const;
export const DESKTOP_STARTUP_MAX_MS = 600_000;
const DesktopStartup = Type.Partial(
  Type.Record(Type.Enum(DESKTOP_STARTUP_MARKS), Type.Number({ minimum: 0, maximum: DESKTOP_STARTUP_MAX_MS })),
  { additionalProperties: false, minProperties: 1 }
);
export type DesktopStartup = Static<typeof DesktopStartup>;

export const DESKTOP_PLATFORMS = ['win32', 'darwin', 'linux', 'unknown'] as const;
const DesktopMemorySample = Type.Object(
  {
    ...DesktopMemory.properties,
    state: Type.Enum(['visible', 'hidden']),
    inCall: Type.Boolean()
  },
  { additionalProperties: false }
);

/** At least one type of telemetry, with no installation or version identifier. */
export const ClientDesktopTelemetry = Type.Object(
  {
    platform: Type.Enum(DESKTOP_PLATFORMS),
    startup: Type.Optional(DesktopStartup),
    memory: Type.Optional(DesktopMemorySample)
  },
  {
    additionalProperties: false,
    anyOf: [{ required: ['startup'] }, { required: ['memory'] }]
  }
);
export type ClientDesktopTelemetry = Static<typeof ClientDesktopTelemetry>;

const RandomId = Type.String({ pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' });
const fact = {
  installationId: RandomId,
  factId: RandomId,
  at: Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$' }),
  version: Type.String({ maxLength: 64, pattern: '^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$' }),
  platform: Type.Enum(DESKTOP_PLATFORMS),
  arch: Type.Enum(['x64', 'arm64', 'ia32', 'arm', 'unknown'])
};
const strict = { additionalProperties: false };

export const DesktopLifecycleFact = Type.Union([
  Type.Object({ ...fact, kind: Type.Enum(['first_launch', 'launch', 'version_update']) }, strict),
  Type.Object(
    {
      ...fact,
      kind: Type.Literal('daily_use'),
      shellVisible: Type.Boolean(),
      inCall: Type.Boolean(),
      trustedUsage: Type.Boolean()
    },
    strict
  )
]);
export type DesktopLifecycleFact = Static<typeof DesktopLifecycleFact>;

export const DesktopActivation = Type.Object({ installationId: RandomId }, strict);
export type DesktopActivation = Static<typeof DesktopActivation>;
export const DESKTOP_ACTIVATION_RETRY_STATUS = 503;
export const DESKTOP_ACTIVATION_SESSION_MS = 15 * 60_000;
export const DESKTOP_LIFECYCLE_MAX_DELAY_MS = 7 * 24 * 60 * 60_000;

const Count = Type.Integer({ minimum: 0 });
const DateKey = Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' });
export const DesktopAdoptionReport = Type.Object({
  ok: Type.Literal(true),
  from: DateKey,
  to: DateKey,
  siteDownloadClicks: Nullable(Count),
  assetDownloads: Nullable(Type.Object({ version: Type.String(), count: Count })),
  lifecycle: Nullable(
    Type.Object({
      trackingSince: DateKey,
      partial: Type.Boolean(),
      provisional: Type.Boolean(),
      lateRecords: Count,
      firstLaunches: Count,
      launches: Count,
      versionUpdates: Count,
      /**
       * Every Moscow date from `from` to `to`, in order; null before lifecycle tracking began. The values add up to
       * firstLaunches, launches and versionUpdates. Optional for an API a release behind.
       */
      days: Type.Optional(
        Type.Array(
          Type.Object({
            date: DateKey,
            firstLaunches: Nullable(Count),
            launches: Nullable(Count),
            versionUpdates: Nullable(Count)
          })
        )
      ),
      matureInstallations: Count,
      activatedWithin30Days: Count,
      usedWithin30Days: Count
    })
  )
});
export type DesktopAdoptionReport = Static<typeof DesktopAdoptionReport>;
