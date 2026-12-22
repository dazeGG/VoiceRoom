import { calendarDate } from './metrics-calendar.policy.ts';

type AcquisitionDayRow = {
  moscow_day: string;
  pageviews: string | number;
  visits: string | number;
  download_clicks: string | number;
  browser_clicks: string | number;
  create_room_clicks?: string | number | undefined;
};

/**
 * One entry for every Moscow date from `start` to `end` (day numbers, both included). A date without an
 * observed row is unavailable (null), not zero, in line with the report totals.
 */
export function acquisitionSeries(rows: readonly AcquisitionDayRow[], start: number, end: number) {
  const byDate = new Map<
    string,
    { pageviews: number; visits: number; downloadClicks: number; browserClicks: number; createRoomClicks: number }
  >();
  for (const row of rows) {
    const day = byDate.get(row.moscow_day) ?? {
      pageviews: 0,
      visits: 0,
      downloadClicks: 0,
      browserClicks: 0,
      createRoomClicks: 0
    };
    day.pageviews += Number(row.pageviews);
    day.visits += Number(row.visits);
    day.downloadClicks += Number(row.download_clicks);
    day.browserClicks += Number(row.browser_clicks);
    day.createRoomClicks += Number(row.create_room_clicks ?? 0);
    byDate.set(row.moscow_day, day);
  }
  return Array.from({ length: end - start + 1 }, (_, index) => {
    const date = calendarDate(start + index);
    const day = byDate.get(date);
    return {
      date,
      pageviews: day?.pageviews ?? null,
      visits: day?.visits ?? null,
      downloadClicks: day?.downloadClicks ?? null,
      browserClicks: day?.browserClicks ?? null,
      ...(rows[0]?.create_room_clicks !== undefined && { createRoomClicks: day?.createRoomClicks ?? null })
    };
  });
}

type DesktopDayRow = {
  day?: Date;
  first_launches?: number | string | null;
  launches?: number | string | null;
  version_updates?: number | string | null;
};

/** The calendar date a PostgreSQL `date` column was parsed to (the driver builds a local-midnight Date). */
const columnDate = (day: Date) =>
  `${String(day.getFullYear()).padStart(4, '0')}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;

/**
 * One entry for every Moscow date from `start` to `end`. Rows of one date (frozen totals and live detail)
 * are added the same way as in the report totals. Dates before lifecycle tracking began (`first`) are null.
 */
export function desktopSeries(rows: readonly DesktopDayRow[], first: number, start: number, end: number) {
  const byDate = new Map<string, { firstLaunches: number; launches: number; versionUpdates: number }>();
  for (const row of rows) {
    if (!row.day) continue;
    const key = columnDate(row.day);
    const day = byDate.get(key) ?? { firstLaunches: 0, launches: 0, versionUpdates: 0 };
    day.firstLaunches += Number(row.first_launches ?? 0);
    day.launches += Number(row.launches ?? 0);
    day.versionUpdates += Number(row.version_updates ?? 0);
    byDate.set(key, day);
  }
  return Array.from({ length: end - start + 1 }, (_, index) => {
    const date = calendarDate(start + index);
    const day =
      start + index < first ? undefined : (byDate.get(date) ?? { firstLaunches: 0, launches: 0, versionUpdates: 0 });
    return {
      date,
      firstLaunches: day?.firstLaunches ?? null,
      launches: day?.launches ?? null,
      versionUpdates: day?.versionUpdates ?? null
    };
  });
}
