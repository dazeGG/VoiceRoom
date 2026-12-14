// Product days are Moscow days and typed dates are the dates typed, whatever zone the browser runs in.

import { afterEach, describe, expect, test } from 'vitest';
import { PRODUCT_PRESETS, fromInputValue, previousProductQuery, productQuery } from '../src/time-range.ts';
import { metricsQuery, previousMetricsQuery } from '../src/pages/metric-report.ts';

const original = process.env.TZ;
afterEach(() => {
  if (original === undefined) delete process.env.TZ;
  else process.env.TZ = original;
});

// 22:30Z on 14 December is 01:30 on the 15th in Moscow, but still the 14th in a UTC browser.
const NOW = Date.parse('2026-12-14T22:30:00Z');
const preset = (id: string) => ({ kind: 'preset', id }) as const;
const typed = (from: string, to: string) =>
  ({ kind: 'custom', from: fromInputValue(from, false) ?? NaN, to: fromInputValue(to, false) ?? NaN }) as const;

describe.each(['UTC', 'Asia/Vladivostok', 'America/Los_Angeles', 'Pacific/Kiritimati'])('browser zone %s', (zone) => {
  test('a preset is cut by Moscow days and the period before it has the days right before', () => {
    process.env.TZ = zone;
    expect(productQuery(preset('7d'), PRODUCT_PRESETS, NOW)).toEqual({ from: '2026-12-09', to: '2026-12-15' });
    expect(previousProductQuery(preset('7d'), PRODUCT_PRESETS, NOW)).toEqual({ from: '2026-12-02', to: '2026-12-08' });
    expect(previousProductQuery(preset('30d'), PRODUCT_PRESETS, NOW)).toEqual({ from: '2026-10-17', to: '2026-11-15' });
    expect(previousProductQuery(preset('all'), PRODUCT_PRESETS, NOW)).toBeNull();
  });

  test('a custom range asks for the dates that were typed and the period before is as long', () => {
    process.env.TZ = zone;
    const range = typed('2026-12-01', '2026-12-10');
    expect(productQuery(range, PRODUCT_PRESETS, NOW)).toEqual({ from: '2026-12-01', to: '2026-12-10' });
    expect(previousProductQuery(range, PRODUCT_PRESETS, NOW)).toEqual({ from: '2026-11-21', to: '2026-11-30' });
    // Across a month and a year boundary, and a leap day.
    expect(previousProductQuery(typed('2027-01-02', '2027-01-03'), PRODUCT_PRESETS, NOW)).toEqual({
      from: '2026-12-31',
      to: '2027-01-01'
    });
    expect(previousProductQuery(typed('2028-03-01', '2028-03-01'), PRODUCT_PRESETS, NOW)).toEqual({
      from: '2028-02-29',
      to: '2028-02-29'
    });
  });

  test('the metrics report asks for the same days, current and before, within its cap', () => {
    process.env.TZ = zone;
    expect(metricsQuery(preset('7d'), PRODUCT_PRESETS, NOW, 366)).toEqual({ from: '2026-12-09', to: '2026-12-15' });
    expect(previousMetricsQuery(preset('7d'), PRODUCT_PRESETS, NOW, 366)).toEqual({
      from: '2026-12-02',
      to: '2026-12-08'
    });
    expect(metricsQuery(typed('2026-12-01', '2026-12-10'), PRODUCT_PRESETS, NOW, 366)).toEqual({
      from: '2026-12-01',
      to: '2026-12-10'
    });
    // «Всё время» is cut to the 366 days that end on the last one.
    expect(metricsQuery(preset('all'), PRODUCT_PRESETS, NOW, 366)).toEqual({ from: '2025-12-15', to: '2026-12-15' });
  });
});
