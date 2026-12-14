import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarDay } from '../../../src/domains/admin/metrics-calendar.policy.ts';
import { acquisitionSeries, desktopSeries } from '../../../src/domains/admin/metrics-daily-series.policy.ts';

const row = (moscow_day: string, visits: number, extra: Partial<Record<string, number>> = {}) => ({
  moscow_day,
  pageviews: String(visits * 2),
  visits: String(visits),
  download_clicks: String(extra.download ?? 0),
  browser_clicks: String(extra.browser ?? 0)
});

test('acquisition series has an entry per date and keeps unobserved dates unavailable', () => {
  const rows = [row('2027-01-02', 3, { download: 1 }), row('2027-01-02', 2, { browser: 4 }), row('2027-01-04', 1)];
  const days = acquisitionSeries(rows, calendarDay('2027-01-01'), calendarDay('2027-01-05'));
  assert.deepEqual(
    days.map(({ date }) => date),
    ['2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05']
  );
  assert.deepEqual(days[0], {
    date: '2027-01-01',
    pageviews: null,
    visits: null,
    downloadClicks: null,
    browserClicks: null
  });
  assert.deepEqual(days[1], { date: '2027-01-02', pageviews: 10, visits: 5, downloadClicks: 1, browserClicks: 4 });
  assert.equal(days[2]?.visits, null);
  assert.equal(days[4]?.pageviews, null);
  assert.equal(
    days.reduce((total, day) => total + (day.visits ?? 0), 0),
    rows.reduce((total, { visits }) => total + Number(visits), 0)
  );
});

test('acquisition series of an empty range is all unavailable', () => {
  const days = acquisitionSeries([], calendarDay('2027-01-01'), calendarDay('2027-01-02'));
  assert.equal(days.length, 2);
  assert.ok(days.every(({ visits }) => visits === null));
});

// The driver parses a PostgreSQL date to a local-midnight Date.
const local = (year: number, month: number, day: number) => new Date(year, month - 1, day);

test('desktop series adds frozen totals and live detail of one date and nulls dates before tracking', () => {
  const rows = [
    { day: local(2027, 1, 3), first_launches: 1, launches: 2, version_updates: 0 },
    { day: local(2027, 1, 3), first_launches: 2, launches: 1, version_updates: 1 },
    { day: local(2027, 1, 3), mature: 4 },
    { day: local(2027, 1, 5), first_launches: '3', launches: '0', version_updates: null }
  ];
  const days = desktopSeries(rows, calendarDay('2027-01-03'), calendarDay('2027-01-02'), calendarDay('2027-01-06'));
  assert.deepEqual(days[0], { date: '2027-01-02', firstLaunches: null, launches: null, versionUpdates: null });
  assert.deepEqual(days[1], { date: '2027-01-03', firstLaunches: 3, launches: 3, versionUpdates: 1 });
  assert.deepEqual(days[2], { date: '2027-01-04', firstLaunches: 0, launches: 0, versionUpdates: 0 });
  assert.deepEqual(days[3], { date: '2027-01-05', firstLaunches: 3, launches: 0, versionUpdates: 0 });
  assert.equal(days.length, 5);
  assert.equal(
    days.reduce((total, day) => total + (day.firstLaunches ?? 0), 0),
    6
  );
});
