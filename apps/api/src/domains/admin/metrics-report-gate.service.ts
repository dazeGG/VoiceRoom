import { DomainError } from '../../platform/http/domain-error.ts';

/** Just under the console's five-minute refresh, so a page left open still gets fresh numbers. */
const KEEP_MS = 240_000;
const MAX_WAITING = 4;
const MAX_KEPT = 50;

/**
 * Keeps heavy reports from taking the database pool away from rooms and calls. One report is built at
 * a time, equal requests share it, and a finished one is kept for a few minutes. Reports past the
 * queue limit are refused at once. Waiting holds no connection.
 */
export function createReportGate<T>({
  keepMs = KEEP_MS,
  maxWaiting = MAX_WAITING,
  maxKept = MAX_KEPT,
  now = Date.now
}: { keepMs?: number; maxWaiting?: number; maxKept?: number; now?: () => number } = {}) {
  const pending = new Map<string, Promise<T>>();
  const kept = new Map<string, { value: T; until: number }>();
  let last: Promise<unknown> = Promise.resolve();

  function keep(key: string, value: T): void {
    if (keepMs <= 0) return;
    for (const [other, { until }] of kept) if (until <= now()) kept.delete(other);
    const oldest = kept.keys().next();
    if (kept.size >= maxKept && !oldest.done) kept.delete(oldest.value);
    kept.set(key, { value, until: now() + keepMs });
  }

  return async (key: string, build: () => Promise<T>): Promise<T> => {
    const ready = kept.get(key);
    if (ready && ready.until > now()) return ready.value;
    const shared = pending.get(key);
    if (shared) return shared;
    // One of the pending reports is being built, the others wait.
    if (pending.size > maxWaiting) {
      throw new DomainError('internal_error', 503, 'Too many metrics reports are being prepared');
    }
    const report = last
      .then(build)
      .then((value) => {
        keep(key, value);
        return value;
      })
      .finally(() => pending.delete(key));
    pending.set(key, report);
    // A failed report must not stop the ones behind it.
    last = report.catch(() => {});
    return report;
  };
}

export type ReportGate<T> = ReturnType<typeof createReportGate<T>>;
