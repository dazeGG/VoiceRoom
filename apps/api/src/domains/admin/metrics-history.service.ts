import type pg from 'pg';
import { VOICE_HISTORY_KEEP_DAYS } from '@voiceroom/shared/contracts/admin';
import { codeOf } from '../../platform/error-code.ts';
import { kyselyOn, type DatabaseTransaction } from '../../platform/db/kysely.ts';
import { lockKeys, withSessionLock } from '../../platform/db/locks.ts';
import { forgetActivityBefore } from '../account/activity.repository.ts';
import { scrubCallAcceptances } from '../messaging/call-history.repository.ts';
import { forgetAccountsBefore, forgetRoomsBefore } from '../rooms/voice-session.repository.ts';
import {
  CONVERSION_KEEP_MS,
  materializeConversion,
  scrubConversionDetails
} from './metrics-conversion-history.repository.ts';
import { createAdminStatsRepository } from './admin-stats.repository.ts';
import {
  calendarDate,
  calendarDay,
  DAY_MS,
  FREEZE_GRACE_DAYS,
  moscowDay,
  moscowMidnight
} from './metrics-calendar.policy.ts';
import { scrubGuestMessages } from './metrics-guest-message.repository.ts';
import {
  materializeHistory,
  historyInputsChanged,
  previewHistory,
  qualityCutoff,
  readHistoryGuard,
  voiceCutoffHasNewInputs,
  type HistoryCutoffs
} from './metrics-history.repository.ts';

function hasCoverage(guard: Awaited<ReturnType<typeof readHistoryGuard>>, cutoffs: HistoryCutoffs) {
  const { voiceBefore, activityBefore } = cutoffs;
  const qualityBefore = qualityCutoff(cutoffs);
  return (
    guard &&
    (!qualityBefore || (guard.quality_before !== null && guard.quality_before >= qualityBefore)) &&
    (!voiceBefore || (!guard.voice_dirty && guard.voice_before !== null && guard.voice_before >= voiceBefore)) &&
    (!activityBefore || (!guard.activity_dirty && guard.activity_day !== null && guard.activity_day >= activityBefore))
  );
}

export function createMetricsHistoryService({ pool, now = Date.now }: { pool: pg.Pool; now?: () => number }) {
  const db = kyselyOn(pool);
  const stats = createAdminStatsRepository({ pool });

  async function prepareScrub(trx: DatabaseTransaction, cutoffs: HistoryCutoffs): Promise<HistoryCutoffs | null> {
    const guard = await readHistoryGuard(trx);
    if (!guard) return cutoffs;
    if (!hasCoverage(guard, cutoffs)) {
      const { voiceBefore, activityBefore, asOf } = cutoffs;
      const previous = guard.voice_before;
      // The timestamp cutoff moves on every timer tick. Rebuild the same
      // day's snapshots only if the new interval contains detail to scrub.
      if (
        !voiceBefore ||
        activityBefore ||
        !previous ||
        guard.voice_dirty ||
        !guard.quality_before ||
        guard.quality_before < previous ||
        moscowDay(+voiceBefore) !== moscowDay(+previous) ||
        (await voiceCutoffHasNewInputs(trx, voiceBefore, previous, asOf))
      )
        return cutoffs;
    }
    const lastSweep = new Date(
      Math.min(
        cutoffs.voiceBefore ? +(guard.voice_as_of ?? guard.as_of) : Infinity,
        cutoffs.activityBefore ? +(guard.activity_as_of ?? guard.as_of) : Infinity
      )
    );
    return (await historyInputsChanged(trx, cutoffs, lastSweep)) ? cutoffs : null;
  }

  async function prepareConversion(trx: DatabaseTransaction, cutoffs: HistoryCutoffs) {
    const { asOf } = cutoffs;
    const detailCutoff = new Date(asOf.getTime() - CONVERSION_KEEP_MS);
    const guard = await readHistoryGuard(trx);
    const newDay = !guard?.conversion_before || moscowDay(+guard.conversion_before) !== moscowDay(+detailCutoff);
    await materializeConversion(trx, detailCutoff, cutoffs, newDay);
    await trx
      .updateTable('metrics_history_guard')
      .set({ conversion_before: detailCutoff })
      .where((eb) => eb.or([eb('conversion_before', 'is', null), eb('conversion_before', '<', detailCutoff)]))
      .where('singleton', '=', true)
      .execute();
    await scrubConversionDetails(trx, detailCutoff);
  }

  function sweep<T>(run: (trx: DatabaseTransaction) => Promise<T>): Promise<T> {
    return withSessionLock(pool, lockKeys.metricsHistory, async (locked) => {
      // Product writes can update a milestone after the snapshot starts.
      for (let attempt = 1; ; attempt++) {
        try {
          return await locked.transaction().setIsolationLevel('repeatable read').execute(run);
        } catch (error) {
          if (codeOf(error) !== '40001' || attempt >= 3) throw error;
        }
      }
    });
  }

  function scrubVoice(voiceBefore: Date, asOf: Date) {
    const cutoffs = { voiceBefore, asOf };
    return sweep(async (trx) => {
      const target = await prepareScrub(trx, cutoffs);
      if (target) await materializeHistory(trx, target);
      const before = Math.min(voiceBefore.getTime(), asOf.getTime() - CONVERSION_KEEP_MS);
      await scrubCallAcceptances(trx, before);
      await scrubGuestMessages(trx, new Date(before));
      await prepareConversion(trx, cutoffs);
      return forgetRoomsBefore(trx, voiceBefore, asOf);
    });
  }

  function scrubActivity(activityBefore: string, asOf: Date) {
    const cutoffs = { activityBefore, asOf };
    return sweep(async (trx) => {
      const target = await prepareScrub(trx, cutoffs);
      await stats.rollUp(activityBefore, calendarDate(moscowDay(asOf.getTime())), trx);
      if (target) await materializeHistory(trx, target);
      const cutoff = new Date(moscowMidnight(calendarDay(activityBefore)));
      const before = Math.min(cutoff.getTime(), asOf.getTime() - CONVERSION_KEEP_MS);
      await scrubCallAcceptances(trx, before);
      await scrubGuestMessages(trx, new Date(before));
      await prepareConversion(trx, cutoffs);
      await forgetActivityBefore(trx, activityBefore, calendarDate(moscowDay(+asOf - FREEZE_GRACE_DAYS * DAY_MS)));
      await forgetAccountsBefore(trx, activityBefore, asOf);
    });
  }

  function dryRun(cutoff?: Date) {
    return db
      .transaction()
      .setIsolationLevel('repeatable read')
      .setAccessMode('read only')
      .execute(async (trx) => {
        const asOf = new Date(now());
        const voiceBefore = cutoff ?? new Date(asOf.getTime() - VOICE_HISTORY_KEEP_DAYS * DAY_MS);
        const cutoffs = { asOf, voiceBefore, activityBefore: calendarDate(moscowDay(voiceBefore.getTime())) };
        const target = await prepareScrub(trx, cutoffs);
        return {
          ...cutoffs,
          materializeThrough: target && { voiceBefore: target.voiceBefore, activityBefore: target.activityBefore },
          ...(await previewHistory(trx, target ?? cutoffs))
        };
      });
  }

  return Object.freeze({ scrubVoice, scrubActivity, dryRun });
}

export type MetricsHistoryService = ReturnType<typeof createMetricsHistoryService>;
