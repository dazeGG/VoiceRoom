import {
  DESKTOP_MEMORY_MAX_MB,
  DESKTOP_PROCESS_TYPES,
  DESKTOP_STARTUP_MARKS,
  DESKTOP_STARTUP_MAX_MS,
  type DesktopMemory,
  type DesktopStartup
} from '@voiceroom/shared/contracts/desktop-telemetry';
import { isRecord } from '@voiceroom/shared/guards';

function isMeasurement(value: unknown, maximum: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= maximum;
}

export function parseDesktopMemory(value: unknown): DesktopMemory | undefined {
  if (!isRecord(value) || !isRecord(value.total)) return;
  const totalMb = value.total.memoryMb;
  if (!isMeasurement(totalMb, DESKTOP_MEMORY_MAX_MB)) return;

  const byType: NonNullable<DesktopMemory['byType']> = {};
  if (isRecord(value.byType)) {
    for (const type of DESKTOP_PROCESS_TYPES) {
      const reading = value.byType[type];
      if (isRecord(reading) && isMeasurement(reading.memoryMb, totalMb)) byType[type] = reading.memoryMb;
    }
  }
  return Object.keys(byType).length ? { totalMb, byType } : { totalMb };
}

/** An empty object means the shell supports startup marks, but none are available yet. */
export function parseDesktopStartup(value: unknown): DesktopStartup | undefined {
  if (!isRecord(value)) return;
  const startup: DesktopStartup = {};
  for (const mark of DESKTOP_STARTUP_MARKS) {
    const ms = value[mark];
    if (isMeasurement(ms, DESKTOP_STARTUP_MAX_MS)) startup[mark] = ms;
  }
  return startup;
}
