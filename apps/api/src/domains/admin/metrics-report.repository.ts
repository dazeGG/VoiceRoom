import { sql } from 'kysely';
import { Type, type Static, type TSchema } from 'typebox';
import { Value } from 'typebox/value';
import {
  MetricsActivity,
  MetricsConnected,
  MetricsConversion,
  MetricsCoverage,
  MetricsGroups,
  MetricsRetention,
  type MetricsReport
} from '@voiceroom/shared/contracts/metrics';
import type { Database } from '../../platform/db/kysely.ts';
import {
  calendarDate,
  calendarDay,
  FIRST_DAY,
  METRICS_DEFINITION,
  METRICS_TIMEZONE,
  moscowDay,
  moscowMidnight,
  moscowWeek,
  VOICE_COVERAGE_START
} from './metrics-calendar.policy.ts';
import {
  conversionRow,
  readConversion,
  readConversionCoverage,
  withLateConversionCoverage
} from './metrics-conversion-history.repository.ts';
import {
  connectedRow,
  meaningfulRow,
  range,
  readHistory,
  readHistoryGuard,
  retentionRow,
  weeklyRow
} from './metrics-history.repository.ts';
import { readQualityDays } from './metrics-quality.repository.ts';

function stored<T extends TSchema>(schema: T, value: unknown): Static<T> {
  if (!Value.Check(schema, value)) throw new Error('Invalid stored metrics row');
  return value;
}

function reportRows<F extends { date: string }, A, R>(
  dates: number[],
  frozen: F[],
  live: (date: number) => A,
  convert: (row: F | A, date: string, frozen: boolean) => R
) {
  const byDate = new Map(frozen.map((row) => [row.date, row]));
  return dates.map((day) => {
    const date = calendarDate(day);
    const snapshot = byDate.get(date);
    return snapshot ? convert(snapshot, date, true) : convert(live(day), date, false);
  });
}

function unfrozen(dates: number[], frozen: { date: string }[]) {
  const storedDates = new Set(frozen.map((row) => row.date));
  return dates.filter((day) => !storedDates.has(calendarDate(day)));
}

function liveInputs<T>(input: T | null): T {
  if (input === null) throw new Error('Missing live metrics inputs');
  return input;
}

type ReportDays = { start: number; end: number; from: string; to: string };
const dayText = sql<string>`to_char(day, 'YYYY-MM-DD')`.as('date');
const weekText = sql<string>`to_char(week, 'YYYY-MM-DD')`.as('date');

export function readMetricsReport(db: Database, dates: ReportDays, asOf: Date): Promise<MetricsReport> {
  return db
    .transaction()
    .setIsolationLevel('repeatable read')
    .setAccessMode('read only')
    .execute(async (trx) => {
      const { start, end, from, to } = dates;
      const firstWeek = moscowWeek(start);
      const lastWeek = moscowWeek(end);
      const firstMonday = calendarDate(firstWeek);
      const lastMonday = calendarDate(lastWeek);
      const [groups, activity, connected, cohorts, conversions, coverage, guard] = await Promise.all([
        trx
          .selectFrom('metrics_live_group_weeks')
          .selectAll()
          .select(weekText)
          .where('definition_version', '=', METRICS_DEFINITION)
          .where('week', '>=', sql<Date>`${firstMonday}::date`)
          .where('week', '<=', sql<Date>`${lastMonday}::date`)
          .execute(),
        trx
          .selectFrom('metrics_meaningful_days')
          .selectAll()
          .select(dayText)
          .where('definition_version', '=', METRICS_DEFINITION)
          .where('day', '>=', sql<Date>`${from}::date`)
          .where('day', '<=', sql<Date>`${to}::date`)
          .execute(),
        trx
          .selectFrom('metrics_connected_days')
          .selectAll()
          .select(dayText)
          .where('definition_version', '=', METRICS_DEFINITION)
          .where('day', '>=', sql<Date>`${from}::date`)
          .where('day', '<=', sql<Date>`${to}::date`)
          .execute(),
        trx
          .selectFrom('metrics_retention_weeks')
          .selectAll()
          .select(weekText)
          .where('definition_version', '=', METRICS_DEFINITION)
          .where('week', '>=', sql<Date>`${firstMonday}::date`)
          .where('week', '<=', sql<Date>`${lastMonday}::date`)
          .execute(),
        trx
          .selectFrom('metrics_conversion_weeks')
          .selectAll()
          .select(weekText)
          .where('definition_version', '=', METRICS_DEFINITION)
          .where('week', '>=', sql<Date>`${firstMonday}::date`)
          .where('week', '<=', sql<Date>`${lastMonday}::date`)
          .where('frozen_at', 'is not', null)
          .execute(),
        readConversionCoverage(trx, asOf, { start: firstWeek, end: lastWeek }),
        readHistoryGuard(trx)
      ]);

      const days = range(start, end);
      const weeks = range(firstWeek, lastWeek, 7);
      const liveGroups = unfrozen(weeks, groups);
      const liveActivity = unfrozen(days, activity);
      const liveConnected = unfrozen(days, connected);
      const liveCohorts = unfrozen(weeks, cohorts);
      const coverageByDate = new Map(coverage.map((row) => [row.date, row]));
      // Materialization starts with the first observed conversion week.
      const untrackedConversion = (week: number) =>
        moscowMidnight(week + 7) <= (guard?.conversion_before?.getTime() ?? -Infinity) &&
        !coverageByDate.has(calendarDate(week));
      const liveConversion = unfrozen(weeks, conversions).filter((week) => !untrackedConversion(week));
      const conversionStart = liveConversion[0];
      const conversionEnd = liveConversion.at(-1);
      const [history, conversion, quality] = await Promise.all([
        (async () => {
          if (!liveGroups.length && !liveActivity.length && !liveConnected.length && !liveCohorts.length) return null;
          // Earlier surviving observations establish cohort membership. The guard preserves
          // first sightings before the scrub horizon in the milestone table.
          const earliestCohortInput = Math.min(
            liveCohorts[0] ?? Infinity,
            guard?.voice_before && guard.activity_day && !guard.voice_dirty && !guard.activity_dirty
              ? Math.min(moscowDay(+guard.voice_before), calendarDay(guard.activity_day))
              : FIRST_DAY
          );
          const activityFrom = (liveActivity[0] ?? Infinity) - 29;
          const activityThrough = (liveActivity.at(-1) ?? -Infinity) + 1;
          const cohortFrom = liveCohorts.length ? earliestCohortInput : Infinity;
          const cohortThrough = (liveCohorts.at(-1) ?? -Infinity) + 7;
          const retentionThrough = cohortThrough + 28;
          const window = (from: number, through: number) =>
            Number.isFinite(from)
              ? {
                  from: new Date(moscowMidnight(from)),
                  through: new Date(moscowMidnight(Math.min(moscowDay(+asOf) + 1, through)))
                }
              : null;
          return readHistory(trx, asOf, {
            report: {
              activity: window(Math.min(activityFrom, cohortFrom), Math.max(activityThrough, retentionThrough)),
              connected: window(
                Math.min((liveConnected[0] ?? Infinity) - 29, cohortFrom),
                Math.max((liveConnected.at(-1) ?? -Infinity) + 1, cohortThrough)
              ),
              voice: window(
                Math.min(liveGroups[0] ?? Infinity, activityFrom, cohortFrom),
                Math.max((liveGroups.at(-1) ?? -Infinity) + 7, activityThrough, retentionThrough)
              ),
              cohorts: window(liveCohorts[0] ?? Infinity, cohortThrough)
            }
          });
        })(),
        conversionStart !== undefined && conversionEnd !== undefined
          ? readConversion(trx, asOf, { start: conversionStart, end: conversionEnd, coverage })
          : null,
        readQualityDays(trx, start, end, asOf, guard)
      ]);
      const toGroups = (row: (typeof groups)[number] | ReturnType<typeof weeklyRow>, date: string, frozen: boolean) =>
        stored(MetricsGroups, {
          date,
          frozen,
          asOf: row.as_of.toISOString(),
          rooms: row.room_count,
          people: row.people_count,
          overlapSeconds: row.overlap_seconds,
          roomKinds: row.room_kinds,
          unknownPersonStays: row.unknown_person_stays,
          unknownPersonSeconds: row.unknown_person_seconds,
          coverage: row.coverage
        });

      const currentWeek = moscowWeek(moscowDay(asOf.getTime()));
      const previousWeek = currentWeek - 7;
      const previousDate = calendarDate(previousWeek);
      const comparableThrough = moscowMidnight(previousWeek) + asOf.getTime() - moscowMidnight(currentWeek);
      const previousComparable =
        history &&
        lastWeek === currentWeek &&
        firstWeek <= previousWeek &&
        moscowMidnight(previousWeek) >= VOICE_COVERAGE_START &&
        comparableThrough > moscowMidnight(previousWeek) &&
        !groups.some((row) => row.date === previousDate)
          ? toGroups(
              weeklyRow(
                { ...history, stays: history.stays.filter((stay) => stay.closed <= comparableThrough) },
                previousWeek,
                asOf,
                comparableThrough
              ),
              previousDate,
              false
            )
          : null;

      return {
        ok: true,
        from,
        to,
        timezone: METRICS_TIMEZONE,
        definitionVersion: METRICS_DEFINITION,
        quality,
        groups: reportRows(weeks, groups, (date) => weeklyRow(liveInputs(history), date, asOf), toGroups),
        previousComparable,
        activity: reportRows(
          days,
          activity,
          (date) => meaningfulRow(liveInputs(history), date, asOf),
          (row, date, frozen) => {
            const coverage = stored(
              Type.Object({ dau: MetricsCoverage, wau: MetricsCoverage, mau: MetricsCoverage }),
              row.coverage
            );
            const actions = stored(
              Type.Object({
                dau: MetricsActivity.properties.windows.properties.dau.properties.actions,
                wau: MetricsActivity.properties.windows.properties.wau.properties.actions,
                mau: MetricsActivity.properties.windows.properties.mau.properties.actions
              }),
              row.actions
            );
            return {
              date,
              frozen,
              asOf: row.as_of.toISOString(),
              windows: {
                dau: { people: row.dau, accounts: row.account_dau, actions: actions.dau, coverage: coverage.dau },
                wau: { people: row.wau, accounts: row.account_wau, actions: actions.wau, coverage: coverage.wau },
                mau: { people: row.mau, accounts: row.account_mau, actions: actions.mau, coverage: coverage.mau }
              }
            };
          }
        ),
        connected: reportRows(
          days,
          connected,
          (date) => connectedRow(liveInputs(history), date, asOf),
          (row, date, frozen) => ({
            date,
            frozen,
            asOf: row.as_of.toISOString(),
            wau: row.wau,
            mau: row.mau,
            coverage: stored(MetricsConnected.properties.coverage, row.coverage)
          })
        ),
        retention: reportRows(
          weeks,
          cohorts,
          (date) => retentionRow(liveInputs(history), date, asOf),
          (row, date, frozen) => {
            const coverage = stored(
              Type.Object({
                ...MetricsCoverage.properties,
                w1: MetricsCoverage,
                w2: MetricsCoverage,
                w4: MetricsCoverage
              }),
              row.coverage
            );
            const cell = (window: 'w1' | 'w2' | 'w4') => {
              const observed = coverage[window];
              const retained = observed.observedFrom === null ? null : row[window];
              return {
                retained,
                rate: retained !== null && row.cohort_size >= 5 ? retained / row.cohort_size : null,
                coverage: observed
              };
            };
            return stored(MetricsRetention, {
              date,
              frozen,
              asOf: row.as_of.toISOString(),
              cohortSize: row.cohort_size,
              coverage,
              windows: { w1: cell('w1'), w2: cell('w2'), w4: cell('w4') }
            });
          }
        ),
        conversion: reportRows(
          weeks,
          conversions,
          (date) => conversionRow(untrackedConversion(date) ? null : liveInputs(conversion), date, asOf),
          (row, date, frozen) => {
            const virality = stored(
              Type.Object({
                ...MetricsConversion.properties.virality.properties,
                creators: Type.Optional(MetricsConversion.properties.virality.properties.creators)
              }),
              row.virality
            );
            const coverage = stored(MetricsConversion.properties.coverage, row.coverage);
            return stored(MetricsConversion, {
              date,
              frozen,
              asOf: row.as_of.toISOString(),
              matureAt: row.mature_at.toISOString(),
              coverage: frozen ? withLateConversionCoverage(coverage, coverageByDate.get(date)) : coverage,
              funnel: row.funnel,
              registration: row.registration,
              sources: row.sources,
              virality: { ...virality, creators: virality.creators ?? null }
            });
          }
        )
      };
    });
}
