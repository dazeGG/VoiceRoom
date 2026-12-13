// The server section: the metrics of the minutes over the chosen span, each against the range before when the
// server really has it, one column per node, the note when there are none, and the notice on a failure.

import { cleanup, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test } from 'vitest';
import SystemPage from '../src/pages/SystemPage.vue';
import { stubApi } from './helpers/api.ts';
import { renderAsStaff } from './helpers/render.ts';
import { renderInFrame } from './helpers/render-in-frame.ts';
import { stubChartBox } from './helpers/chart-box.ts';
import type { SystemSample } from '@voiceroom/shared/contracts/admin';
import { at, DAY, denied, HOUR, mediaSample, must, primaryNode, sample, system } from './helpers/stats-fixtures.ts';

let restoreChartBox = () => {};
beforeEach(() => {
  restoreChartBox = stubChartBox();
});
afterEach(() => {
  cleanup();
  restoreChartBox();
});

const span = (url: URL) => Number(url.searchParams.get('to')) - Number(url.searchParams.get('from'));

const metricList = () => within(screen.getByRole('radiogroup', { name: 'Показатель сервера' }));

test('the server section draws the minutes over the chosen span and says when there are none', async () => {
  let empty = false;
  const calls = stubApi({
    'GET /api/admin/system': () =>
      empty ? { body: { ...system, samples: [], from: at - HOUR, bucketSeconds: 60 } } : { body: system }
  });
  renderInFrame(SystemPage);

  expect(await screen.findByRole('img', { name: 'Процессор' })).toBeTruthy();
  // The average of the processor over the span, the latest memory share in its own metric.
  expect(metricList().getByRole('radio', { name: 'Процессор', checked: true, description: '12,5%' })).toBeTruthy();
  expect(metricList().getByRole('radio', { name: 'Память', description: '37,5%' })).toBeTruthy();
  expect(screen.getByText(/Точка — 5 мин/)).toBeTruthy();
  expect(span(must(calls[0], 'the first request').url)).toBe(DAY);
  // The range before it is read too, a day back.
  expect(calls).toHaveLength(2);
  expect(Number(must(calls[1], 'the earlier request').url.searchParams.get('to'))).toBeLessThan(
    Number(must(calls[0], 'the first request').url.searchParams.get('from')) + 1000
  );

  empty = true;
  // The span is chosen in the page header.
  await userEvent.click(screen.getByRole('button', { name: 'Сутки' }));
  await userEvent.click(
    within(await screen.findByRole('group', { name: 'Готовые периоды' })).getByRole('button', { name: '1 ч' })
  );
  expect(await screen.findByText(/Замеров за этот период нет/)).toBeTruthy();
  expect(span(must(calls.at(-1), 'the last request').url)).toBe(HOUR);
  // The control stays so a longer span can be chosen.
  await userEvent.click(screen.getByRole('button', { name: '1 ч' }));
  expect(
    within(await screen.findByRole('group', { name: 'Готовые периоды' })).getByRole('button', {
      name: '1 ч',
      pressed: true
    })
  ).toBeTruthy();
});

test('the range before is set beside this one only where the server really has it, bucket for bucket', async () => {
  const earlier = (url: URL) => Number(url.searchParams.get('to')) < Date.now() - HOUR;
  let reply: (url: URL) => { body: unknown } = (url) => ({
    body: {
      ...system,
      from: Number(url.searchParams.get('from')),
      to: Number(url.searchParams.get('to')),
      samples: [sample(at - DAY - 300_000, { cpuPct: 5 }), sample(at - DAY, { cpuPct: 5 })]
    }
  });
  stubApi({ 'GET /api/admin/system': (url) => (earlier(url) ? reply(url) : { body: system }) });
  const view = renderAsStaff(SystemPage);
  // 12,5% now against 5% a day before: 7,5 points more.
  expect(await screen.findByRole('radio', { name: 'Процессор', description: '12,5% +7,5 п.п.' })).toBeTruthy();
  expect(screen.getByText('прошлый период')).toBeTruthy();
  view.unmount();

  // The server kept the minutes of a shorter span only: nothing to compare, and the page says so.
  reply = (url) => ({
    body: {
      ...system,
      from: Number(url.searchParams.get('to')) - HOUR,
      to: Number(url.searchParams.get('to')),
      samples: [sample(at - DAY, { cpuPct: 5 })]
    }
  });
  renderAsStaff(SystemPage);
  expect(await screen.findByRole('radio', { name: 'Процессор', description: '12,5%' })).toBeTruthy();
  expect(screen.getByText(/Прошлый период сравнить нельзя/)).toBeTruthy();
  expect(screen.queryByText('прошлый период')).toBeNull();
});

test('a failed read of the range before leaves the page and its figures as they are', async () => {
  stubApi({
    'GET /api/admin/system': (url) =>
      Number(url.searchParams.get('to')) < Date.now() - HOUR
        ? { status: 500, body: { ok: false, error: 'boom', code: 'internal_error' } }
        : { body: system }
  });
  renderAsStaff(SystemPage);
  expect(await screen.findByRole('radio', { name: 'Процессор', description: '12,5%' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Повторить' })).toBeNull();
});

test('the media server shows its traffic, its losses each way with too little traffic left blank, and when LiveKit was not read', async () => {
  const quiet = { sfuPacketsIn: 200, sfuLostIn: 1, sfuPacketsOut: 300, sfuLostOut: 3, sfuRetransmitOut: 0 };
  const unread = {
    sfuBytesIn: null,
    sfuBytesOut: null,
    sfuPacketsIn: null,
    sfuLostIn: null,
    sfuPacketsOut: null,
    sfuLostOut: null,
    sfuRetransmitOut: null,
    sfuCpuPct: null,
    sfuRssBytes: null,
    videoScreensMax: null,
    videoCamerasMax: null,
    videoMbpsMax: null,
    videoBudgetMbps: null,
    mediaLowered: null,
    mediaRefused: null
  };
  let latest: Partial<SystemSample> = {};
  let both = false;
  stubApi({
    'GET /api/admin/system': () => ({
      body: {
        ...system,
        samples: both
          ? [sample(at - 300_000, latest), sample(at, latest)]
          : [...system.samples.slice(0, -1), sample(at, latest)]
      }
    })
  });
  const node = () => within(screen.getByRole('region', { name: 'Петербург' }));
  const fact = (label: string) =>
    must(node().getByText(label).closest<HTMLElement>('.admin-fact'), label).querySelector('dd')?.textContent ?? '';
  const view = renderAsStaff(SystemPage);
  await screen.findByRole('img', { name: 'Процессор' });
  // 22.5 MB in a minute is 3 Mbit/s; 15 of 30 015 packets lost on the way in, 300 of 60 000 on the way out.
  expect(fact('Трафик')).toBe('↓ 3 ↑ 6 Мбит/с');
  expect(fact('Потери')).toBe('↓ 0,05% ↑ 0,5%');
  // Video: counts only, against the budget.
  expect(fact('Видео')).toBe('12 из 550 Мбит/с');
  expect(fact('Экранов и камер')).toBe('2 · 1');
  // The charts of the calls are in their own group.
  await userEvent.click(
    within(screen.getByRole('radiogroup', { name: 'Группа показателей' })).getByRole('radio', { name: 'Звонки' })
  );
  for (const name of [
    'Трафик от сервера',
    'Трафик к серверу',
    'Потери к серверу',
    'Потери от сервера',
    'Видеотрафик'
  ]) {
    expect(metricList().getByRole('radio', { name })).toBeTruthy();
  }
  expect(metricList().getByRole('radio', { name: 'Отказано в видео' })).toBeTruthy();
  view.unmount();

  latest = quiet;
  both = true;
  const second = renderAsStaff(SystemPage);
  await screen.findByRole('img', { name: 'Процессор' });
  expect(fact('Потери')).toBe('↓ — ↑ —');
  // Too little traffic to tell a loss: the metric has nothing to draw and is left out.
  await userEvent.click(
    within(screen.getByRole('radiogroup', { name: 'Группа показателей' })).getByRole('radio', { name: 'Звонки' })
  );
  expect(metricList().queryByRole('radio', { name: 'Потери к серверу' })).toBeNull();
  second.unmount();

  latest = unread;
  renderAsStaff(SystemPage);
  await screen.findByRole('img', { name: 'Процессор' });
  expect(fact('Трафик')).toBe('↓ — ↑ — Мбит/с');
  expect(fact('Видео')).toBe('Нет данных');
  expect(fact('Память LiveKit')).toBe('—');
  await userEvent.click(
    within(screen.getByRole('radiogroup', { name: 'Группа показателей' })).getByRole('radio', { name: 'Звонки' })
  );
  expect(metricList().queryByRole('radio', { name: 'Трафик от сервера' })).toBeNull();
  expect(metricList().queryByRole('radio', { name: 'Видеотрафик' })).toBeNull();
});

test('a span of more than a day names the date with the time', async () => {
  stubApi({ 'GET /api/admin/system': { body: { ...system, from: at - 3 * DAY } } });
  renderAsStaff(SystemPage);
  const chart = await screen.findByRole('img', { name: 'Процессор' });
  expect(chart.querySelector('text[text-anchor="middle"]')?.textContent).toMatch(/\d{2}\.\d{2}, \d{2}:\d{2}/);
});

test('an hour-sized point is named in hours', async () => {
  stubApi({ 'GET /api/admin/system': { body: { ...system, bucketSeconds: 7200 } } });
  renderAsStaff(SystemPage);
  expect(await screen.findByText(/Точка — 2 ч/)).toBeTruthy();
});

test('a role the section is not for is told so, and a failed load can be retried', async () => {
  stubApi({ 'GET /api/admin/system': denied });
  renderAsStaff(SystemPage);
  expect(await screen.findByText('Этот раздел недоступен вашей роли.')).toBeTruthy();
  cleanup();

  let fail = true;
  stubApi({
    'GET /api/admin/system': () =>
      fail ? { status: 500, body: { ok: false, error: 'boom', code: 'internal_error' } } : { body: system }
  });
  renderAsStaff(SystemPage);
  const retry = await screen.findByRole('button', { name: 'Повторить' });
  fail = false;
  await userEvent.click(retry);
  expect(await screen.findByRole('img', { name: 'Процессор' })).toBeTruthy();
});

test('both nodes are named in the metrics they share, each has a column, and the Moscow view hides the primary ones', async () => {
  const media = { ...mediaSample(at), sfuBytesIn: null };
  const calls = stubApi({
    'GET /api/admin/system': {
      body: {
        ...system,
        nodes: [
          { ...primaryNode(sample(at)), samples: system.samples },
          { region: 'moscow', role: 'media', resourceScope: 'process', latest: media, samples: [media] }
        ]
      }
    }
  });
  renderAsStaff(SystemPage);
  const primary = within(await screen.findByRole('region', { name: 'Петербург' }));
  const secondary = within(screen.getByRole('region', { name: 'Москва' }));
  expect(primary.getByRole('progressbar', { name: 'Диск' })).toBeTruthy();
  expect(secondary.getByRole('progressbar', { name: 'Процессор LiveKit' })).toBeTruthy();
  expect(secondary.getByText('120 МБ')).toBeTruthy();
  expect(secondary.getByText('↓ — ↑ 6 Мбит/с')).toBeTruthy();
  expect(secondary.queryByRole('progressbar', { name: 'Диск' })).toBeNull();
  expect(secondary.queryByText('База')).toBeNull();
  // A long value keeps to one line: its row does not wrap.
  expect(primary.getByText('Трафик').closest('.admin-fact')).toBeTruthy();

  expect(metricList().getByRole('radio', { name: 'Процессор · Петербург' })).toBeTruthy();
  expect(metricList().getByRole('radio', { name: 'Процессор LiveKit · Москва' })).toBeTruthy();
  const groups = within(screen.getByRole('radiogroup', { name: 'Группа показателей' }));
  await userEvent.click(groups.getByRole('radio', { name: 'API' }));
  expect(await screen.findByRole('radio', { name: 'Ответ API' })).toBeTruthy();

  const asked = calls.length;
  const servers = within(screen.getByRole('radiogroup', { name: 'Сервер' }));
  await userEvent.click(servers.getByRole('radio', { name: 'Москва' }));
  expect(screen.queryByRole('region', { name: 'Петербург' })).toBeNull();
  expect(screen.queryByRole('radio', { name: 'Ответ API' })).toBeNull();
  expect(screen.queryByRole('radio', { name: 'База данных' })).toBeNull();
  // Few metrics are not set in groups.
  expect(screen.queryByRole('radiogroup', { name: 'Группа показателей' })).toBeNull();
  expect(screen.getByRole('radio', { name: 'Процессор LiveKit' })).toBeTruthy();
  expect(await screen.findByRole('img', { name: 'Процессор LiveKit' })).toBeTruthy();
  expect(calls).toHaveLength(asked);
});
