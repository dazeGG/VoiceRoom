import type { Kysely } from 'kysely';
import type { SiteAnalyticsSource } from '@voiceroom/shared/contracts/metrics';
import type { Database } from '../../platform/db/kysely.ts';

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
    create_room_clicks?: string;
    create_room_visits?: string;
  };
}

export function readAcquisitionCoverage(db: Kysely<AcquisitionDatabase>) {
  return db.selectFrom('voice_room_analytics.coverage').select('tracking_since').executeTakeFirst();
}

export function readAcquisition(db: Kysely<AcquisitionDatabase>, from: string, to: string) {
  return (
    db
      .selectFrom('voice_room_analytics.acquisition')
      // The independently installed view may still have the previous set of columns.
      .selectAll()
      .select((eb) => eb.cast<string>('day', 'text').as('moscow_day'))
      .where('day', '>=', from)
      .where('day', '<=', to)
      .execute()
  );
}

export async function recordCollectionTransition(db: Database, enabled: boolean) {
  // The single API replica records a new boundary only when the state changes.
  await db
    .insertInto('metrics_site_collection_transitions')
    .columns(['enabled'])
    .expression(
      db
        .selectNoFrom((eb) => eb.cast<boolean>(eb.val(enabled), 'boolean').as('enabled'))
        .where((eb) =>
          eb(
            eb.selectFrom('metrics_site_collection_transitions').select('enabled').orderBy('at', 'desc').limit(1),
            'is distinct from',
            enabled
          )
        )
    )
    .execute();
}

export function readCollectionTransitions(db: Database, start: Date, asOf: Date) {
  return db
    .selectFrom('metrics_site_collection_transitions')
    .select(['at', 'enabled'])
    .where((eb) =>
      eb(
        'at',
        '>=',
        eb.fn.coalesce(
          eb
            .selectFrom('metrics_site_collection_transitions')
            .select('at')
            .where('at', '<', start)
            .orderBy('at', 'desc')
            .limit(1),
          eb.val(start)
        )
      )
    )
    .where('at', '<=', asOf)
    .orderBy('at')
    .execute();
}
