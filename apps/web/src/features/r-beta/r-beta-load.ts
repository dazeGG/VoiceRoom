// The app's own load during calls, minute by minute, apart for calls with and
// without an own screen share. It stays on this computer: processor percent and
// memory only, no rooms and no people.

import { isRecord } from '@voiceroom/shared/guards';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import type { Mode, ModeLoad } from './r-beta';

const LOAD_KEY = 'voice-room:r-beta:load';
/** The newest ten hours of each mode. */
export const KEPT_MINUTES = 600;
export const SAMPLE_MS = 60_000;

// A minute is [processor in tenths of a percent, private memory in MB or null where the app cannot tell it].
const Minute = Type.Tuple([
  Type.Integer({ minimum: 0, maximum: 1000 }),
  Type.Union([Type.Integer({ minimum: 0 }), Type.Null()])
]);
const Minutes = Type.Array(Minute, { maxItems: KEPT_MINUTES });
const Stored = Type.Object({ voice: Minutes, stream: Minutes });
type Samples = Static<typeof Stored>;

function readSamples(): Samples {
  try {
    const raw = localStorage.getItem(LOAD_KEY);
    const value: unknown = raw ? JSON.parse(raw) : null;
    if (Value.Check(Stored, value)) return value;
  } catch {
    // Damaged or unavailable: nothing is collected yet.
  }
  return { voice: [], stream: [] };
}

export function recordMinute(mode: Mode, cpuPct: number, memoryMb: number | null): void {
  const samples = readSamples();
  const memory = memoryMb === null ? null : Math.round(memoryMb);
  samples[mode].push([Math.round(Math.min(100, Math.max(0, cpuPct)) * 10), memory]);
  samples[mode] = samples[mode].slice(-KEPT_MINUTES);
  try {
    localStorage.setItem(LOAD_KEY, JSON.stringify(samples));
  } catch {
    // Without storage there is nothing to compare later.
  }
}

export function median(values: readonly number[]): number | null {
  const sorted = [...values].sort((a, b) => a - b);
  const low = sorted[Math.floor((sorted.length - 1) / 2)];
  const high = sorted[Math.ceil((sorted.length - 1) / 2)];
  return low === undefined || high === undefined ? null : (low + high) / 2;
}

export function readModeLoads(): Record<Mode, ModeLoad> {
  const samples = readSamples();
  const summary = (minutes: Samples['voice']): ModeLoad => {
    const cpu = median(minutes.map(([tenths]) => tenths));
    return {
      minutes: minutes.length,
      cpu: cpu === null ? null : cpu / 10,
      memoryMb: median(minutes.flatMap(([, mb]) => (mb === null ? [] : [mb])))
    };
  };
  return { voice: summary(samples.voice), stream: summary(samples.stream) };
}

/**
 * The app's private memory: its working sets added up would count what its
 * processes share several times. Windows apps report it since desktop 1.10.
 */
function privateMemoryMb(memory: unknown): number | null {
  const value = isRecord(memory) && isRecord(memory.total) ? memory.total.privateMemoryMb : undefined;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

interface Counters {
  appCpuMs: number;
  systemTotalMs: number;
  at: number;
}

/**
 * Reads the desktop bridge once a minute and records the minute between two
 * reads. `start` begins anew, so a minute never mixes two modes.
 */
export function createLoadSampler(read: () => Promise<unknown>) {
  let timer: ReturnType<typeof setInterval> | undefined;
  let generation = 0;

  function stop(): void {
    generation += 1;
    clearInterval(timer);
    timer = undefined;
  }

  function start(mode: Mode): void {
    stop();
    const current = generation;
    let before: Counters | null = null;
    const sample = async () => {
      const value = await read().catch(() => null);
      if (current !== generation || !isRecord(value)) return;
      const { appCpuMs, systemTotalMs } = value;
      if (typeof appCpuMs !== 'number' || typeof systemTotalMs !== 'number') return;
      const now = { appCpuMs, systemTotalMs, at: performance.now() };
      // A computer that slept in between did not spend that minute in a call.
      if (before && now.at - before.at < SAMPLE_MS * 2) {
        const total = now.systemTotalMs - before.systemTotalMs;
        const app = now.appCpuMs - before.appCpuMs;
        if (total > 0 && app >= 0) recordMinute(mode, (app / total) * 100, privateMemoryMb(value.memory));
      }
      before = now;
    };
    void sample();
    timer = setInterval(() => void sample(), SAMPLE_MS);
  }

  return { start, stop };
}
