import type { Kysely } from 'kysely';
import type { SiteAnalyticsSource } from '@voiceroom/shared/contracts/metrics';

export interface AcquisitionDatabase {
  'voice_room_analytics.coverage': { tracking_since: string };
  'voice_room_analytics.acquisition': {
    day: string;
    source: SiteAnalyticsSource;
    pageviews: string;
    visits: string;
    download_clicks: string;
    download_visits: string;
    browser_clicks: string;
    browser_visits: string;
  };
}

export function readAcquisitionCoverage(db: Kysely<AcquisitionDatabase>) {
  return db.selectFrom('voice_room_analytics.coverage').select('tracking_since').executeTakeFirst();
}

export function readAcquisition(db: Kysely<AcquisitionDatabase>, from: string, to: string) {
  return db
    .selectFrom('voice_room_analytics.acquisition')
    .select((eb) => eb.cast<string>('day', 'text').as('moscow_day'))
    .select(['source', 'pageviews', 'visits', 'download_clicks', 'download_visits', 'browser_clicks', 'browser_visits'])
    .where('day', '>=', from)
    .where('day', '<=', to)
    .execute();
}
