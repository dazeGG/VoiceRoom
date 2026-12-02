import { Type, type Static } from 'typebox';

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
