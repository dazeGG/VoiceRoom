import { Type, type Static } from 'typebox';
import { Nullable, Ok } from './http.ts';
import { ROOM_CREATION_BUTTONS } from './rooms.ts';

export const ENTRY_SOURCES = ['invite', 'public_site_cta', 'desktop', 'direct', 'campaign', 'unknown'] as const;
export const EntrySource = Type.Enum(ENTRY_SOURCES);
export type EntrySource = Static<typeof EntrySource>;

export const SITE_CTA_QUERY = { key: 'entry', value: 'site' } as const;

const guestId = Type.Optional(Type.String({ pattern: '^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$' }));
const roomId = Type.String({ minLength: 1, maxLength: 64 });

export const MetricsIntake = Type.Union([
  Type.Object(
    { kind: Type.Literal('sighting'), guestId, source: Type.Optional(EntrySource), roomId: Type.Optional(roomId) },
    { additionalProperties: false }
  ),
  Type.Object({ kind: Type.Literal('link_open'), guestId, roomId }, { additionalProperties: false })
]);
export type MetricsIntake = Static<typeof MetricsIntake>;

const Count = Type.Integer({ minimum: 0 });
const Seconds = Type.Number({ minimum: 0 });
const DateKey = Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' });
const Instant = Type.String();
const DateRange = { from: Type.Optional(DateKey), to: Type.Optional(DateKey) };
export const MAX_METRICS_DAYS = 366;
export const MAX_PEOPLE_DAYS = 90;

export const MetricsRange = Type.Object(DateRange);
export type MetricsRange = Static<typeof MetricsRange>;

export const SITE_ANALYTICS_PAGES = [
  '/',
  '/discord-alternative',
  '/screen-sharing',
  '/voice-chat-for-games',
  '/widgets',
  '/download'
] as const;
export const SITE_ANALYTICS_SOURCES = ['direct', 'internal', 'search', 'social', 'other'] as const;
export const SiteAnalyticsSource = Type.Enum(SITE_ANALYTICS_SOURCES);
export type SiteAnalyticsSource = Static<typeof SiteAnalyticsSource>;
export const SiteAnalyticsEvent = Type.Enum(['pageview', 'download', 'open_in_browser', 'create_room']);
export const SiteAnalyticsIntake = Type.Object(
  {
    page: Type.Enum(SITE_ANALYTICS_PAGES),
    source: SiteAnalyticsSource,
    event: SiteAnalyticsEvent,
    visit: Type.String({ pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' })
  },
  { additionalProperties: false }
);
export type SiteAnalyticsIntake = Static<typeof SiteAnalyticsIntake>;

/** Null for a Moscow date without an observed row: an empty date is unavailable, not zero. */
const AcquisitionDay = Type.Object({
  date: DateKey,
  pageviews: Nullable(Count),
  visits: Nullable(Count),
  downloadClicks: Nullable(Count),
  browserClicks: Nullable(Count),
  createRoomClicks: Type.Optional(Nullable(Count))
});
const AcquisitionClick = Type.Object({
  clicks: Count,
  visits: Count,
  rate: Nullable(Type.Number({ minimum: 0, maximum: 1 }))
});
export const AcquisitionReport = Type.Union([
  Type.Object({ ok: Type.Literal(true), available: Type.Literal(false) }),
  Type.Object({
    ok: Type.Literal(true),
    available: Type.Literal(true),
    from: DateKey,
    to: DateKey,
    trackingSince: DateKey,
    coveredDays: Type.Optional(Count),
    partial: Type.Optional(Type.Boolean()),
    provisional: Type.Boolean(),
    pageviews: Count,
    visits: Count,
    /** Every Moscow date from `from` to `to`, in order. Their non-null values add up to the totals. Optional for an API a release behind. */
    days: Type.Optional(Type.Array(AcquisitionDay)),
    sources: Type.Array(Type.Object({ source: SiteAnalyticsSource, visits: Count })),
    createRoom: Type.Optional(AcquisitionClick),
    download: AcquisitionClick,
    openInBrowser: AcquisitionClick
  })
]);
export type AcquisitionReport = Static<typeof AcquisitionReport>;

const RoomCreationCounts = Type.Object({
  total: Count,
  account: Count,
  guest: Count,
  permanent: Count,
  temporary: Count
});
export const RoomCreationReport = Ok({
  from: DateKey,
  to: DateKey,
  trackingSince: Nullable(DateKey),
  counts: Nullable(RoomCreationCounts),
  buttons: Type.Array(
    Type.Object({
      button: Type.Enum([...ROOM_CREATION_BUTTONS, 'unknown']),
      ...RoomCreationCounts.properties
    })
  ),
  days: Type.Array(Type.Object({ date: DateKey, total: Nullable(Count) }))
});
export type RoomCreationReport = Static<typeof RoomCreationReport>;

export const MEANINGFUL_ACTIONS = [
  'voice',
  'message',
  'reaction',
  'call_placed',
  'call_answered',
  'room_created'
] as const;
export type MeaningfulAction = (typeof MEANINGFUL_ACTIONS)[number];
const Action = Type.Enum(MEANINGFUL_ACTIONS);
export const ACTIVITY_WINDOWS = ['dau', 'wau', 'mau'] as const;
const ActivityWindow = Type.Enum(ACTIVITY_WINDOWS);
export const RETENTION_WINDOWS = ['w1', 'w2', 'w4'] as const;
const RetentionWindow = Type.Enum(RETENTION_WINDOWS);
export const LIVE_GROUP_KINDS = ['static_main', 'temporary_main', 'widget', 'unknown'] as const;
const LiveGroupKind = Type.Enum(LIVE_GROUP_KINDS);

const CoverageFields = {
  from: Instant,
  through: Instant,
  observedFrom: Nullable(Instant),
  observedThrough: Nullable(Instant),
  partial: Type.Boolean(),
  provisional: Type.Boolean(),
  late_records: Type.Optional(Count),
  sources: Type.Optional(Type.Record(Type.String(), Type.String()))
};
export const MetricsCoverage = Type.Object(CoverageFields);
export type MetricsCoverage = Static<typeof MetricsCoverage>;
const Bucket = { date: DateKey, asOf: Instant, frozen: Type.Boolean() };
const GroupTotals = Type.Object({ rooms: Count, people: Count, overlapSeconds: Seconds });
export const MetricsGroups = Type.Object({
  ...Bucket,
  ...GroupTotals.properties,
  roomKinds: Type.Record(LiveGroupKind, GroupTotals),
  unknownPersonStays: Count,
  unknownPersonSeconds: Seconds,
  coverage: MetricsCoverage
});
export type MetricsGroups = Static<typeof MetricsGroups>;

const PeopleCount = Type.Object({ people: Count, accounts: Count });
const ActionBreakdown = Type.Record(Action, PeopleCount);
export const MetricsActivity = Type.Object({
  ...Bucket,
  windows: Type.Record(
    ActivityWindow,
    Type.Object({ ...PeopleCount.properties, actions: ActionBreakdown, coverage: MetricsCoverage })
  )
});
export type MetricsActivity = Static<typeof MetricsActivity>;

export const MetricsConnected = Type.Object({
  ...Bucket,
  wau: Count,
  mau: Count,
  coverage: Type.Object({ wau: MetricsCoverage, mau: MetricsCoverage })
});
export type MetricsConnected = Static<typeof MetricsConnected>;

const RetentionCell = Type.Object({
  retained: Nullable(Count),
  rate: Nullable(Type.Number({ minimum: 0, maximum: 1 })),
  coverage: MetricsCoverage
});
export const MetricsRetention = Type.Object({
  ...Bucket,
  cohortSize: Count,
  coverage: MetricsCoverage,
  windows: Type.Record(RetentionWindow, RetentionCell)
});
export type MetricsRetention = Static<typeof MetricsRetention>;

const CreatorTotals = Type.Object({
  roomsCreated: Count,
  guestArrivals: Count,
  guestJoins: Count,
  linkedRegistrations: Count
});
export const MetricsConversion = Type.Object({
  ...Bucket,
  matureAt: Instant,
  coverage: Type.Object({
    ...CoverageFields,
    legacyClientsUntracked: Type.Boolean(),
    sightings: Count,
    identifiedSightings: Count,
    linkOpens: Count,
    identifiedLinkOpens: Count,
    attempts: Count,
    identifiedAttempts: Count,
    auxiliaryCaptures: Type.Optional(Count)
  }),
  funnel: Type.Object({ entries: Count, attempts: Count, admissions: Count, activations: Count }),
  registration: Type.Object({ afterActivation: Count, withoutActivation: Count }),
  sources: Type.Record(EntrySource, Count),
  virality: Type.Object({
    knownCreators: CreatorTotals,
    unknownCreators: CreatorTotals,
    creators: Nullable(Type.Array(CreatorTotals))
  })
});
export type MetricsConversion = Static<typeof MetricsConversion>;

export const QUALITY_SIGNALS = ['uplinkLossPct', 'jitterBufferMs', 'rttMs', 'concealedPct', 'gapsPerMin'] as const;
export const QUALITY_VERDICTS = ['good', 'unstable', 'bad'] as const;
const QualityVerdict = Type.Enum(QUALITY_VERDICTS);
const QualityDistribution = Type.Object({
  count: Count,
  median: Nullable(Seconds),
  p90: Nullable(Seconds),
  worst: Nullable(Seconds)
});
const QualityTotals = Type.Object(
  {
    stays: Count,
    voiceMinutes: Seconds,
    sampledMinutes: Count,
    signals: Type.Record(Type.Enum(QUALITY_SIGNALS), QualityDistribution),
    polls: Type.Object({
      count: Count,
      good: Count,
      unstable: Count,
      bad: Count,
      median: Nullable(QualityVerdict),
      p90: Nullable(QualityVerdict),
      worst: Nullable(QualityVerdict)
    })
  },
  { additionalProperties: false }
);
export type QualityTotals = Static<typeof QualityTotals>;

const QualityBreakdown = Type.Object(
  {
    client: Type.Enum(['desktop_app', 'desktop_rust', 'browser', 'mobile', 'unknown']),
    region: Type.Enum(['spb', 'moscow', 'unknown']),
    roomKind: Type.Enum([...LIVE_GROUP_KINDS, 'call', 'meet']),
    ...QualityTotals.properties
  },
  { additionalProperties: false }
);
export type QualityBreakdown = Static<typeof QualityBreakdown>;
export const MetricsQualityDay = Type.Object(
  {
    ...Bucket,
    timezone: Type.Literal('Europe/Moscow'),
    definitionVersion: Count,
    coverage: MetricsCoverage,
    totals: QualityTotals,
    breakdowns: Type.Array(QualityBreakdown)
  },
  { additionalProperties: false }
);
export type MetricsQualityDay = Static<typeof MetricsQualityDay>;

export const MetricsReport = Ok({
  from: DateKey,
  to: DateKey,
  timezone: Type.Literal('Europe/Moscow'),
  definitionVersion: Count,
  groups: Type.Array(MetricsGroups),
  previousComparable: Nullable(MetricsGroups),
  activity: Type.Array(MetricsActivity),
  connected: Type.Array(MetricsConnected),
  retention: Type.Array(MetricsRetention),
  conversion: Type.Array(MetricsConversion),
  quality: Type.Optional(Type.Array(MetricsQualityDay))
});
export type MetricsReport = Static<typeof MetricsReport>;

const PeopleKind = Type.Enum(['account', 'guest']);
const PersonRef = Type.String({ pattern: '^person-[a-f0-9]{64}$' });
export const PeopleQuery = Type.Object(
  {
    ...DateRange,
    kind: PeopleKind,
    offset: Type.Optional(Type.String({ pattern: '^([0-9]{1,4}|10000)$' })),
    limit: Type.Optional(Type.String({ pattern: '^([1-9]|[1-4][0-9]|50)$' }))
  },
  { additionalProperties: false }
);
export type PeopleQuery = Static<typeof PeopleQuery>;
export const PersonParams = Type.Object({ ref: PersonRef });
const PersonIdentity = {
  ref: PersonRef,
  kind: PeopleKind,
  label: Type.String()
};
const PersonSummary = Type.Object(
  {
    ...PersonIdentity,
    firstSeenWeek: DateKey,
    lastSeenDate: DateKey,
    activity: Type.Enum(['within_7_days', 'within_30_days', 'older'])
  },
  { additionalProperties: false }
);
const PersonMilestones = Type.Object({
  ...PersonIdentity,
  voiceName: Nullable(Type.String()),
  accountRef: Nullable(PersonRef),
  firstSeenAt: Instant,
  lastSeenAt: Instant,
  firstVoiceAt: Nullable(Instant),
  registeredAt: Nullable(Instant),
  sourceFrom: Instant,
  sourceThrough: Instant,
  partial: Type.Boolean(),
  expired: Type.Boolean()
});
export const PeoplePage = Ok({
  from: DateKey,
  to: DateKey,
  items: Type.Array(PersonSummary),
  nextOffset: Nullable(Count)
});
export type PeoplePage = Static<typeof PeoplePage>;
export const PersonDetail = Ok({
  person: PersonMilestones,
  detailFrom: Instant,
  actions: Type.Record(Action, Count),
  rooms: Type.Array(Type.Object({ ref: Type.String(), lastAt: Instant }))
});
export type PersonDetail = Static<typeof PersonDetail>;
