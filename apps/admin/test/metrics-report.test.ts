import { cleanup, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import type {
  MetricsCoverage,
  MetricsReport,
  PeoplePage as PeoplePageData,
  PersonDetail,
  QualityTotals
} from '@voiceroom/shared/contracts/metrics';
import PeoplePage from '../src/pages/PeoplePage.vue';
import AcquisitionFunnelPage from '../src/pages/acquisition/AcquisitionFunnelPage.vue';
import AudienceActivityPage from '../src/pages/audience/AudienceActivityPage.vue';
import AudienceRetentionPage from '../src/pages/audience/AudienceRetentionPage.vue';
import QualityConnectionPage from '../src/pages/quality/QualityConnectionPage.vue';
import ProductDesktop from '../src/pages/product/ProductDesktop.vue';
import OverviewMetrics from '../src/pages/overview/OverviewMetrics.vue';
import OverviewPage from '../src/pages/OverviewPage.vue';
import { allowedTabs, viewsOf } from '../src/tabs.ts';
import { staffOf, stubApi, type Reply } from './helpers/api.ts';
import { renderAsStaff } from './helpers/render.ts';
import { stubChartBox } from './helpers/chart-box.ts';

// The product metrics are read on four pages, each from the same report: shown together here.
const ProductMetrics = defineComponent({
  render: () => [h(AudienceActivityPage), h(AudienceRetentionPage), h(AcquisitionFunnelPage), h(QualityConnectionPage)]
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('Desktop adoption renders the three sources and the cohort denominator independently', async () => {
  const calls = stubApi({
    'GET /api/admin/metrics/desktop': {
      body: {
        ok: true,
        from: '2026-12-01',
        to: '2026-12-07',
        siteDownloadClicks: 0,
        assetDownloads: { version: '2.1.0', count: 53 },
        lifecycle: {
          trackingSince: '2026-12-02',
          partial: true,
          provisional: true,
          lateRecords: 2,
          firstLaunches: 11,
          launches: 34,
          versionUpdates: 3,
          matureInstallations: 9,
          activatedWithin30Days: 2,
          usedWithin30Days: 7
        }
      }
    }
  });
  renderAsStaff(ProductDesktop, {
    props: {
      range: {
        kind: 'custom',
        from: Date.parse('2026-12-01T12:00:00+03:00'),
        to: Date.parse('2026-12-07T12:00:00+03:00')
      }
    }
  });
  const panel = within(await screen.findByRole('region', { name: 'Desktop' }));
  const totals = await panel.findByRole('list', { name: 'Скачивания и запуски Desktop' });
  const values = within(totals)
    .getAllByRole('listitem')
    .map((item) => item.textContent?.trim());
  expect(values).toEqual([
    'Нажатия «Скачать» на сайте0',
    'Скачивания файлов релиза53Версия 2.1.0 · за всё время',
    'Наблюдаемые первые запуски11',
    'Запуски основного процесса34',
    'Подтверждённые обновления3'
  ]);
  expect(panel.getByText('Установки с полными 30 днями наблюдения')).toBeTruthy();
  expect(panel.getByText(/Данные о запусках, обновлениях и использовании сообщает приложение Desktop/)).toBeTruthy();
  expect(panel.getByText('Для части периода 30 дней ещё не прошли.')).toBeTruthy();
  expect(new URLSearchParams(calls[0]?.url.search).get('from')).toBe('2026-12-01');
});

test('Desktop adoption shows unavailable lifecycle coverage while keeping download counts visible', async () => {
  stubApi({
    'GET /api/admin/metrics/desktop': {
      body: {
        ok: true,
        from: '2026-12-01',
        to: '2026-12-07',
        siteDownloadClicks: 5,
        assetDownloads: null,
        lifecycle: null
      }
    }
  });
  renderAsStaff(ProductDesktop, { props: { range: { kind: 'preset', id: '30d' } } });
  const panel = within(await screen.findByRole('region', { name: 'Desktop' }));
  expect(await panel.findByText('Данные об использовании Desktop за этот период недоступны')).toBeTruthy();
  expect(panel.getByText('5')).toBeTruthy();
});

test('Overview refreshes the aggregate on focus and every five minutes', async () => {
  vi.useFakeTimers();
  const calls = stubApi({ 'GET /api/admin/metrics': { body: report } });
  const metricReads = () => calls.filter(({ url }) => url.pathname === '/api/admin/metrics').length;
  renderAsStaff(OverviewPage);
  expect(metricReads()).toBe(1);
  await vi.advanceTimersByTimeAsync(299_999);
  expect(metricReads()).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(metricReads()).toBe(2);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(metricReads()).toBe(2);
  window.dispatchEvent(new Event('focus'));
  expect(metricReads()).toBe(3);
  await vi.advanceTimersByTimeAsync(299_999);
  expect(metricReads()).toBe(3);
  await vi.advanceTimersByTimeAsync(1);
  expect(metricReads()).toBe(4);
});

const start = '2026-12-07T00:00:00+03:00';
const end = '2026-12-14T00:00:00+03:00';
const coverage: MetricsCoverage = {
  from: start,
  through: end,
  observedFrom: start,
  observedThrough: '2026-12-08T12:00:00+03:00',
  partial: false,
  provisional: true
};
const missing = { ...coverage, observedFrom: null, observedThrough: null };
const totals = { rooms: 1, people: 2, overlapSeconds: 1800 };
const action = { people: 1, accounts: 0 };
const day = { date: '2026-12-08', asOf: coverage.observedThrough ?? start, frozen: false };
const activity = {
  ...action,
  coverage,
  actions: {
    voice: action,
    message: action,
    reaction: action,
    call_placed: action,
    call_answered: action,
    room_created: action
  }
};
const week = { ...day, date: '2026-12-07' };
const groups = {
  ...week,
  ...totals,
  coverage,
  unknownPersonStays: 1,
  unknownPersonSeconds: 60,
  roomKinds: { static_main: totals, temporary_main: totals, widget: totals, unknown: totals }
};
const creator = { roomsCreated: 1, guestArrivals: 2, guestJoins: 1, linkedRegistrations: 1 };
const report: MetricsReport = {
  ok: true,
  from: '2026-12-07',
  to: '2026-12-08',
  timezone: 'Europe/Moscow',
  definitionVersion: 1,
  groups: [groups],
  previousComparable: { ...groups, date: '2026-11-30', rooms: 0 },
  activity: [{ ...day, windows: { dau: activity, wau: activity, mau: activity } }],
  connected: [{ ...day, wau: 3, mau: 4, coverage: { wau: coverage, mau: coverage } }],
  retention: [
    {
      ...week,
      cohortSize: 4,
      coverage,
      windows: {
        w1: { retained: 2, rate: null, coverage },
        w2: { retained: 0, rate: null, coverage },
        w4: { retained: null, rate: null, coverage: missing }
      }
    }
  ],
  conversion: [
    {
      ...week,
      matureAt: '2027-01-12T21:00:00Z',
      coverage: {
        ...coverage,
        legacyClientsUntracked: true,
        sightings: 2,
        identifiedSightings: 2,
        linkOpens: 2,
        identifiedLinkOpens: 2,
        attempts: 1,
        identifiedAttempts: 1
      },
      funnel: { entries: 2, attempts: 1, admissions: 1, activations: 1 },
      registration: { afterActivation: 1, withoutActivation: 0 },
      sources: { invite: 1, public_site_cta: 0, desktop: 0, direct: 0, campaign: 0, unknown: 0 },
      virality: { knownCreators: creator, unknownCreators: creator, creators: [creator] }
    }
  ]
};

test('Product plots frozen and live daily quality and can select a signal and breakdown', async () => {
  const restore = stubChartBox();
  try {
    const distribution = { count: 4, median: 25, p90: 37, worst: 40 };
    const totals: QualityTotals = {
      stays: 3,
      voiceMinutes: 21,
      sampledMinutes: 5,
      signals: {
        uplinkLossPct: distribution,
        jitterBufferMs: distribution,
        rttMs: distribution,
        concealedPct: distribution,
        gapsPerMin: distribution
      },
      polls: { count: 10, good: 6, unstable: 3, bad: 1, median: 'good', p90: 'unstable', worst: 'bad' }
    };
    stubApi({
      'GET /api/admin/metrics': {
        body: {
          ...report,
          quality: [
            {
              ...day,
              date: '2026-12-06',
              frozen: true,
              timezone: 'Europe/Moscow',
              definitionVersion: 1,
              coverage: missing,
              totals,
              breakdowns: []
            },
            {
              ...day,
              date: '2026-12-07',
              frozen: true,
              timezone: 'Europe/Moscow',
              definitionVersion: 1,
              coverage: { ...coverage, provisional: false },
              totals,
              breakdowns: []
            },
            {
              ...day,
              timezone: 'Europe/Moscow',
              definitionVersion: 1,
              coverage,
              totals,
              breakdowns: [{ ...totals, stays: 1, client: 'desktop_app', region: 'moscow', roomKind: 'static_main' }]
            }
          ]
        }
      }
    });
    renderAsStaff(ProductMetrics);
    expect(await screen.findByRole('img', { name: 'Оценки связи' })).toBeTruthy();
    const table = screen.getByRole('region', { name: 'Дневные данные о качестве связи' });
    expect(within(table).getByText('Сохранено')).toBeTruthy();
    expect(within(table).getByText('Предварительно')).toBeTruthy();
    expect(within(table).getByText('Нет данных')).toBeTruthy();
    expect(within(table).getAllByText('21')).toHaveLength(3);

    await userEvent.click(screen.getByRole('combobox', { name: 'Показатель качества' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Время туда и обратно (RTT), мс' }));
    expect(screen.getByRole('img', { name: 'Время туда и обратно (RTT), мс' })).toBeTruthy();
    expect(within(table).getAllByText('37')).toHaveLength(3);

    await userEvent.click(screen.getByRole('combobox', { name: 'Группа подключений' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Приложение · Москва · Постоянные' }));
    expect(within(table).getAllByText('37')).toHaveLength(1);
    expect(within(table).getByText('1')).toBeTruthy();
  } finally {
    restore();
  }
});

test('Overview distinguishes loading, provisional results, comparable weeks and unavailable coverage', async () => {
  const view = renderAsStaff(OverviewMetrics, { props: { report: null, failed: false } });
  expect(screen.getByText('Загружаем метрики…').getAttribute('aria-busy')).toBe('true');
  await view.rerender({ report, failed: false });
  const live = screen.getByRole('region', { name: 'Живые группы на этой неделе по Москве' });
  expect(within(live).getAllByText('Предварительно').length).toBeGreaterThan(0);
  expect(within(live).getByText(/Подключений без известного участника/)).toBeTruthy();
  expect(within(live).getByText('+1 к тому же времени прошлой недели')).toBeTruthy();
  expect(within(live).getByText('Подключавшиеся аккаунты за 7 дней')).toBeTruthy();
  await view.rerender({ report: { ...report, groups: [{ ...groups, coverage: missing }] }, failed: false });
  expect(screen.getByText('Нет данных за эту неделю')).toBeTruthy();
});

test('Product shows funnel denominators, cohort zeroes, missing data and small cohort privacy', async () => {
  const restore = stubChartBox();
  try {
    stubApi({ 'GET /api/admin/metrics': { body: report } });
    renderAsStaff(ProductMetrics);
    expect(await screen.findByRole('img', { name: 'Значимая активность · DAU' })).toBeTruthy();
    const cohorts = screen.getByRole('region', { name: 'Возвращаемость людей' });
    expect(within(cohorts).getByText('2 из 4')).toBeTruthy();
    expect(within(cohorts).getByText('0 из 4')).toBeTruthy();
    expect(within(cohorts).getByText('Нет данных')).toBeTruthy();
    expect(within(cohorts).queryByText(/50%/)).toBeNull();
    expect(screen.getByText(/Последнее окно закроется/)).toBeTruthy();
    expect(screen.getByText('Создатель 1')).toBeTruthy();
    const funnel = screen.getByRole('list', { name: 'Вход в войс' });
    expect(within(funnel).getAllByText('1 из 2')).toHaveLength(3);
    expect(screen.getByRole('link', { name: 'Потери, джиттер и задержка в звонках' }).getAttribute('href')).toBe(
      '/calls'
    );
  } finally {
    restore();
  }
});

const guest: PeoplePageData['items'][number] = {
  ref: `person-${'a'.repeat(64)}`,
  kind: 'guest',
  label: 'aaaa',
  firstSeenWeek: '2026-12-07',
  lastSeenDate: '2026-12-14',
  activity: 'older'
};
const detailGuest: PersonDetail['person'] = {
  ref: guest.ref,
  kind: guest.kind,
  label: guest.label,
  firstSeenAt: start,
  lastSeenAt: end,
  firstVoiceAt: start,
  registeredAt: null,
  sourceFrom: start,
  sourceThrough: end,
  partial: true,
  voiceName: null,
  accountRef: `person-${'b'.repeat(64)}`,
  expired: true
};
const detail: PersonDetail = {
  ok: true,
  person: detailGuest,
  detailFrom: end,
  rooms: [],
  actions: {
    voice: 0,
    message: 0,
    reaction: 0,
    call_placed: 0,
    call_answered: 0,
    room_created: 0
  }
};

test('People is a page of the audience only for admins and does not fetch with a moderator session', () => {
  const peopleOf = (role: 'moderator' | 'admin' | 'superadmin') =>
    viewsOf('audience', staffOf(role).permissions).map(({ id }) => id);
  expect(allowedTabs(staffOf('moderator').permissions)).not.toContain('audience');
  expect(peopleOf('moderator')).not.toContain('people');
  expect(peopleOf('admin')).toContain('people');
  expect(peopleOf('superadmin')).toContain('people');
  const calls = stubApi({});
  renderAsStaff(PeoplePage, {}, 'moderator');
  expect(screen.getByText('Этот раздел недоступен вашей роли.')).toBeTruthy();
  expect(calls).toHaveLength(0);
});

test('People navigates account and guest lists, paginates, and shows expired detail with an account link', async () => {
  let resolveList: (reply: Reply) => void = () => {
    throw new Error('Pending People list was not initialized');
  };
  const pending = new Promise<Reply>((resolve) => {
    resolveList = resolve;
  });
  const calls = stubApi({
    'GET /api/admin/people': (url) => {
      if (url.searchParams.get('kind') === 'account') return pending;
      const later = url.searchParams.get('offset') === '25';
      return {
        body: {
          ok: true,
          from: '2026-12-07',
          to: '2026-12-08',
          nextOffset: later ? null : 25,
          items: later ? [guest] : []
        }
      };
    },
    [`GET /api/admin/people/${guest.ref}`]: { body: detail }
  });
  const openAccount = vi.fn();
  renderAsStaff(PeoplePage, { props: { onOpenAccount: openAccount } });
  expect(screen.getByText('Загружаем список людей…').getAttribute('aria-busy')).toBe('true');
  resolveList({ body: { ok: true, from: '2026-12-07', to: '2026-12-08', nextOffset: null, items: [] } });
  expect(await screen.findByText('За этот период никого не нашли')).toBeTruthy();
  await userEvent.click(screen.getByRole('radio', { name: 'Гости' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Дальше' }));
  expect(await screen.findByText('14.12')).toBeTruthy();
  expect(screen.queryByText('Срок хранения подробностей истёк')).toBeNull();
  await userEvent.click(await screen.findByRole('button', { name: 'Гость aaaa' }));
  const dialog = await screen.findByRole('dialog', { name: 'Сведения о человеке' });
  expect(within(dialog).getByText('Срок хранения подробностей истёк')).toBeTruthy();
  expect(within(dialog).queryByText('Недавние комнаты')).toBeNull();
  await userEvent.click(within(dialog).getByRole('button', { name: 'Открыть карточку аккаунта' }));
  expect(openAccount).toHaveBeenCalledWith(detailGuest.accountRef);
  expect(
    calls.some(({ url }) => url.searchParams.get('kind') === 'guest' && url.searchParams.get('offset') === '25')
  ).toBeTruthy();
});
