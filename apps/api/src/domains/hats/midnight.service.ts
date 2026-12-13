import type { Timer } from '../../platform/types.ts';
import { unrefTimer } from '../../realtime/runtime-types.ts';
import { earnsMidnight, isHatSeason, nextMidnightCheck, resolveHatTimeZone } from './hats.policy.ts';

const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/**
 * Once a minute during the New Year night, offers the midnight hat to every account connected to a
 * voice seat whose local time earns it. The whole morning counts, not the exact midnight, so a late
 * timer, a reconnect or a failed grant is made up for by the next minute.
 */
export function startMidnightChecks(deps: {
  now: () => number;
  setTimeout(this: void, callback: () => void, ms: number): Timer;
  clearTimeout(this: void, timer: Timer): void;
  seats(): Iterable<{ accountUserId?: string | null; hatTimeZone?: string; metricsPresenceLostAt?: number }>;
  grant(userIds: ReadonlySet<string>, at: number): void;
}): () => void {
  let timer: Timer | undefined;

  function check() {
    const at = deps.now();
    if (!isHatSeason(at)) return;
    const accounts = new Set<string>();
    for (const { accountUserId, hatTimeZone, metricsPresenceLostAt } of deps.seats()) {
      // A seat that lost its socket is only held for a reconnect: nobody is in voice there.
      if (!accountUserId || hatTimeZone === undefined || metricsPresenceLostAt !== undefined) continue;
      if (earnsMidnight(at, resolveHatTimeZone(hatTimeZone))) accounts.add(accountUserId);
    }
    if (accounts.size > 0) deps.grant(accounts, at);
  }

  function schedule() {
    const at = deps.now();
    const due = nextMidnightCheck(at);
    if (due === undefined) return;
    timer = deps.setTimeout(
      () => {
        schedule();
        check();
      },
      Math.min(MAX_TIMEOUT_MS, due - at)
    );
    unrefTimer(timer);
  }

  schedule();
  return () => {
    if (timer !== undefined) deps.clearTimeout(timer);
    timer = undefined;
  };
}
