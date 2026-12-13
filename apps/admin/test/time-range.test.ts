// Spans turn into the days and moments the server is asked for.

import { expect, test } from 'vitest';
import {
  PRODUCT_PRESETS,
  SYSTEM_PRESETS,
  fromInputValue,
  moscowDay,
  previousRange,
  productQuery,
  rangeLabel,
  systemQuery,
  toInputValue
} from '../src/time-range.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

test('spans turn into the days and moments the server is asked for', () => {
  const now = Date.parse('2026-10-16T10:00:00Z');
  expect(moscowDay(Date.parse('2026-10-15T21:30:00Z'))).toBe('2026-10-16');
  expect(productQuery({ kind: 'preset', id: '7d' }, PRODUCT_PRESETS, now)).toEqual({
    from: '2026-10-10',
    to: '2026-10-16'
  });
  expect(productQuery({ kind: 'preset', id: 'all' }, PRODUCT_PRESETS, now)).toEqual({
    from: '2000-01-01',
    to: '2026-10-16'
  });
  expect(
    productQuery({ kind: 'custom', from: Date.parse('2026-10-01T09:00:00Z'), to: now }, PRODUCT_PRESETS, now)
  ).toEqual({
    from: '2026-10-01',
    to: '2026-10-16'
  });
  expect(systemQuery({ kind: 'preset', id: '3h' }, SYSTEM_PRESETS, now)).toEqual({
    from: String(now - 3 * HOUR),
    to: String(now)
  });
  expect(systemQuery({ kind: 'custom', from: 1, to: 2 }, SYSTEM_PRESETS, now)).toEqual({ from: '1', to: '2' });
  // An unknown preset falls back to a day.
  expect(systemQuery({ kind: 'preset', id: 'gone' }, SYSTEM_PRESETS, now)).toEqual({
    from: String(now - DAY),
    to: String(now)
  });
});

test('a span is named, and an input value round-trips through a moment', () => {
  expect(rangeLabel({ kind: 'preset', id: '6h' }, SYSTEM_PRESETS, true)).toBe('Последние 6 часов');
  expect(rangeLabel({ kind: 'preset', id: 'gone' }, SYSTEM_PRESETS, true)).toBe('gone');
  const local = new Date(2026, 9, 16, 9, 5).getTime();
  expect(toInputValue(local, true)).toBe('2026-10-16T09:05');
  expect(toInputValue(local, false)).toBe('2026-10-16');
  expect(fromInputValue('2026-10-16T09:05', true)).toBe(local);
  expect(fromInputValue('', true)).toBeNull();
  expect(fromInputValue('not a date', false)).toBeNull();
});

test('the range before a range is as long and ends where the other begins', () => {
  const now = Date.parse('2026-10-16T10:00:00Z');
  const before = (range: Parameters<typeof previousRange>[0]) => {
    const previous = previousRange(range, PRODUCT_PRESETS, now);
    return previous && productQuery(previous, PRODUCT_PRESETS, now);
  };
  // The last 7 days are the 10th to the 16th; the seven before are the 3rd to the 9th.
  expect(before({ kind: 'preset', id: '7d' })).toEqual({ from: '2026-10-03', to: '2026-10-09' });
  expect(before({ kind: 'preset', id: '30d' })).toEqual({ from: '2026-08-18', to: '2026-09-16' });
  // Nothing comes before «Всё время», and an unknown choice has no length.
  expect(previousRange({ kind: 'preset', id: 'all' }, PRODUCT_PRESETS, now)).toBeNull();
  expect(previousRange({ kind: 'preset', id: 'gone' }, PRODUCT_PRESETS, now)).toBeNull();
  // One's own days: the 1st to the 10th is ten days, so the 21st to the 30th of September come before.
  expect(
    before({ kind: 'custom', from: new Date(2026, 9, 1, 12).getTime(), to: new Date(2026, 9, 10, 12).getTime() })
  ).toEqual({ from: '2026-09-21', to: '2026-09-30' });
  // A range of moments is simply shifted back by its own length.
  expect(previousRange({ kind: 'preset', id: '3h' }, SYSTEM_PRESETS, now)).toEqual({
    kind: 'custom',
    from: now - 6 * HOUR,
    to: now - 3 * HOUR
  });
  expect(previousRange({ kind: 'custom', from: 10 * HOUR, to: 14 * HOUR }, SYSTEM_PRESETS, now)).toEqual({
    kind: 'custom',
    from: 6 * HOUR,
    to: 10 * HOUR
  });
});
