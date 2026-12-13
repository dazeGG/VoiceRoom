import { cleanup, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import type {
  MetricsCoverage,
  MetricsReport,
  PeoplePage as PeoplePageData,
  PersonDetail
} from '@voiceroom/shared/contracts/metrics';
import PeoplePage from '../src/pages/PeoplePage.vue';
import AcquisitionFunnelPage from '../src/pages/acquisition/AcquisitionFunnelPage.vue';
import OverviewGroups from '../src/pages/overview/OverviewGroups.vue';
import OverviewPage from '../src/pages/OverviewPage.vue';
import { allowedTabs, viewsOf } from '../src/tabs.ts';
import { staffOf, stubApi, type Reply } from './helpers/api.ts';
import { renderAsStaff } from './helpers/render.ts';
import { stubChartBox } from './helpers/chart-box.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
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

test('Overview distinguishes loading, provisional results, comparable weeks and unavailable coverage', async () => {
  const view = renderAsStaff(OverviewGroups, { props: { report: null, failed: false } });
  expect(screen.getByText('Загружаем метрики…').getAttribute('aria-busy')).toBe('true');
  await view.rerender({ report, failed: false });
  const live = screen.getByRole('region', { name: 'Живые группы' });
  expect(within(live).getByText(/Эта неделя по Москве · Предварительно/)).toBeTruthy();
  expect(within(live).getByText('+1 к прошлой неделе')).toBeTruthy();
  // The seven-day activity and the unknown-person line live in the Audience section.
  expect(within(live).queryByText(/Подключений без известного участника/)).toBeNull();
  expect(within(live).queryByText('Подключавшиеся аккаунты за 7 дней')).toBeNull();
  await userEvent.click(within(live).getByRole('button', { name: 'Подробнее' }));
  expect(view.emitted().openAudience).toHaveLength(1);
  await view.rerender({ report: { ...report, groups: [{ ...groups, coverage: missing }] }, failed: false });
  expect(screen.getByText('Нет данных за эту неделю')).toBeTruthy();
});

test('Product shows funnel denominators and creators', async () => {
  const restore = stubChartBox();
  try {
    stubApi({ 'GET /api/admin/metrics': { body: report } });
    renderAsStaff(AcquisitionFunnelPage);
    expect(await screen.findByText('Создатель 1')).toBeTruthy();
    const funnel = screen.getByRole('list', { name: 'От ссылки до разговора' });
    expect(
      within(funnel)
        .getAllByRole('listitem')
        .map((item) => item.textContent?.replace(/\s+/g, ' ').trim())
    ).toEqual(['2 Открыли ссылку', '1 50% Попытались войти', '1 50% Подключились', '1 50% Провели 5 минут вместе']);
    expect(screen.getByText('1 из 1')).toBeTruthy();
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
