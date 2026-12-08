import type pg from 'pg';
import { sql } from 'kysely';
import { VOICE_HISTORY_KEEP_DAYS } from '@voiceroom/shared/contracts/admin';
import { kyselyOn, type DatabaseTransaction } from '../../platform/db/kysely.ts';
import { lockKeys, lockXact } from '../../platform/db/locks.ts';
import { forgetActivityBefore } from '../account/activity.repository.ts';
import { scrubCallAcceptances } from '../messaging/call-history.repository.ts';
import { forgetAccountsBefore, forgetRoomsBefore } from '../rooms/voice-session.repository.ts';
import {
  CONVERSION_KEEP_MS,
  materializeConversion,
  scrubConversionDetails
} from './metrics-conversion-history.repository.ts';
import { createAdminStatsRepository } from './admin-stats.repository.ts';
import { calendarDate, calendarDay, DAY_MS, moscowDay, moscowMidnight } from './metrics-calendar.policy.ts';
import { scrubGuestMessages } from './metrics-guest-message.repository.ts';
import {
  materializeHistory,
  previewHistory,
  qualityCutoff,
  readHistoryGuard,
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

function nextHorizon(guard: Awaited<ReturnType<typeof readHistoryGuard>>, cutoffs: HistoryCutoffs) {
  const horizon =
    Math.max(
      cutoffs.voiceBefore?.getTime() ?? -Infinity,
      cutoffs.activityBefore ? moscowMidnight(calendarDay(cutoffs.activityBefore)) : -Infinity
    ) + DAY_MS;
  const activityDay = calendarDate(moscowDay(horizon));
  return {
    asOf: cutoffs.asOf,
    voiceBefore: new Date(Math.max(horizon, guard?.voice_before?.getTime() ?? -Infinity)),
    activityBefore: guard?.activity_day && guard.activity_day > activityDay ? guard.activity_day : activityDay
  };
}

export function createMetricsHistoryService({ pool, now = Date.now }: { pool: pg.Pool; now?: () => number }) {
  const db = kyselyOn(pool);
  const stats = createAdminStatsRepository({ pool });

  async function prepareScrub(trx: DatabaseTransaction, cutoffs: HistoryCutoffs): Promise<HistoryCutoffs | null> {
    await lockXact(trx, lockKeys.metricsHistory);
    const guard = await readHistoryGuard(trx);
    if (hasCoverage(guard, cutoffs)) return null;
    // Keep these detail writers ordered with the materialization snapshot and scrub.
    await sql`LOCK TABLE voice_sessions, user_activity_days, metrics_guest_messages IN SHARE ROW EXCLUSIVE MODE`.execute(
      trx
    );
    return nextHorizon(guard, cutoffs);
  }

  async function prepareConversion(trx: DatabaseTransaction, voiceCutoff: Date, asOf: Date, refresh: boolean) {
    const detailCutoff = new Date(asOf.getTime() - CONVERSION_KEEP_MS);
    const cutoff = Math.max(voiceCutoff.getTime(), detailCutoff.getTime());
    const guard = await readHistoryGuard(trx);
    if (refresh || !guard?.conversion_before || cutoff > guard.conversion_before.getTime()) {
      await sql`LOCK TABLE voice_sessions IN SHARE ROW EXCLUSIVE MODE`.execute(trx);
      const horizon = new Date(Math.max(cutoff + DAY_MS, guard?.conversion_before?.getTime() ?? -Infinity));
      await materializeConversion(trx, horizon, asOf);
      await trx
        .insertInto('metrics_history_guard')
        .values({ singleton: true, as_of: asOf, conversion_before: horizon })
        .onConflict((conflict) => conflict.column('singleton').doUpdateSet({ conversion_before: horizon }))
        .execute();
    }
    await scrubConversionDetails(trx, detailCutoff);
  }

  function scrubVoice(voiceBefore: Date, asOf: Date) {
    return db.transaction().execute(async (trx) => {
      const target = await prepareScrub(trx, { voiceBefore, asOf });
      if (target) await materializeHistory(trx, target);
      const before = Math.min(voiceBefore.getTime(), asOf.getTime() - CONVERSION_KEEP_MS);
      await scrubCallAcceptances(trx, before);
      await scrubGuestMessages(trx, new Date(before));
      await prepareConversion(trx, voiceBefore, asOf, target !== null);
      return forgetRoomsBefore(trx, voiceBefore);
    });
  }

  function scrubActivity(activityBefore: string, asOf: Date) {
    return db.transaction().execute(async (trx) => {
      const target = await prepareScrub(trx, { activityBefore, asOf });
      await stats.rollUp(activityBefore, calendarDate(moscowDay(asOf.getTime())), trx);
      if (target) await materializeHistory(trx, target);
      const cutoff = new Date(moscowMidnight(calendarDay(activityBefore)));
      const before = Math.min(cutoff.getTime(), asOf.getTime() - CONVERSION_KEEP_MS);
      await scrubCallAcceptances(trx, before);
      await scrubGuestMessages(trx, new Date(before));
      await prepareConversion(trx, cutoff, asOf, target !== null);
      await forgetActivityBefore(trx, activityBefore);
      await forgetAccountsBefore(trx, activityBefore);
    });
  }

  function dryRun(cutoff?: Date) {
    return db
      .transaction()
      .setIsolationLevel('repeatable read')
      .setAccessMode('read only')
      .execute(async (trx) => {
        const guard = await readHistoryGuard(trx);
        const asOf = new Date(now());
        const voiceBefore = cutoff ?? new Date(asOf.getTime() - VOICE_HISTORY_KEEP_DAYS * DAY_MS);
        const cutoffs = { asOf, voiceBefore, activityBefore: calendarDate(moscowDay(voiceBefore.getTime())) };
        const target = hasCoverage(guard, cutoffs) ? null : nextHorizon(guard, cutoffs);
        return {
          ...cutoffs,
          materializeThrough: target && { voiceBefore: target.voiceBefore, activityBefore: target.activityBefore },
          ...(await previewHistory(trx, target ?? { asOf }))
        };
      });
  }

  return Object.freeze({ scrubVoice, scrubActivity, dryRun });
}

export type MetricsHistoryService = ReturnType<typeof createMetricsHistoryService>;
