import { expect, test } from 'vitest';
import {
  formatSpan,
  fullyObserved,
  periodWords,
  sumKnown,
  weeksOf
} from '../src/pages/acquisition/acquisition-days.ts';

test('spans are worded by their dates', () => {
  expect(formatSpan('2026-12-07', '2026-12-13')).toBe('7–13 декабря');
  expect(formatSpan('2026-11-30', '2026-12-06')).toBe('30 ноября – 6 декабря');
  expect(formatSpan('2026-12-14', '2026-12-14')).toBe('14 декабря');
  expect(formatSpan('2026-12-29', '2027-01-04')).toBe('29 декабря 2026 г. – 4 января 2027 г.');
});

test('dates fall into Moscow weeks from Monday, the newest first, a cut week by its real dates', () => {
  const days = ['2026-12-02', '2026-12-06', '2026-12-07', '2026-12-13', '2026-12-14'].map((date) => ({ date }));
  expect(weeksOf(days).map(({ from, to, days: held }) => [from, to, held.length])).toEqual([
    ['2026-12-14', '2026-12-14', 1],
    ['2026-12-07', '2026-12-13', 2],
    ['2026-12-02', '2026-12-06', 2]
  ]);
});

test('only measured values are summed, and none measured is not zero', () => {
  expect(sumKnown([1, null, 2])).toBe(3);
  expect(sumKnown([null, null])).toBeNull();
  expect(sumKnown([0, null])).toBe(0);
  expect(fullyObserved([1, 2])).toBe(true);
  expect(fullyObserved([1, null])).toBe(false);
  expect(fullyObserved([])).toBe(false);
  expect(fullyObserved(undefined)).toBe(false);
});

test('the period reads right in Russian', () => {
  expect(periodWords(30)).toEqual({ period: '30 дней' });
  expect(periodWords(14)).toEqual({ period: '14 дней' });
  expect(periodWords(21).period).toBe('21 день');
  expect(periodWords(21).legend).toBeDefined();
  expect(periodWords(2).period).toBe('2 дня');
});
