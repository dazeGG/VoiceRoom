import { sql } from 'kysely';
import type { EntrySource, MetricsIntake } from '@voiceroom/shared/contracts/metrics';
import { normalizeGuestId } from '@voiceroom/shared/validation';
import type { Database } from '../../platform/db/kysely.ts';
import { lockKeys, lockXact, tryLockXact } from '../../platform/db/locks.ts';
import { calendarDate, moscowDay, moscowWeek } from './metrics-calendar.policy.ts';
import { ENTRY_WINDOW_MS, LINK_DELAY_MS } from './metrics-conversion.policy.ts';
import type { PersonNamespace } from './metrics-activity.policy.ts';

export type MetricsPerson = { namespace: PersonNamespace; person_id: string };

export function metricsPerson(accountId: string | null, guestId: unknown): MetricsPerson | null {
  if (accountId) return { namespace: 'account', person_id: accountId };
  const id = normalizeGuestId(guestId);
  return id ? { namespace: 'guest', person_id: id } : null;
}

export async function boundConversionSql(db: Database) {
  await sql`SET LOCAL statement_timeout = '1500ms'`.execute(db);
  await sql`SET LOCAL lock_timeout = '1500ms'`.execute(db);
}

async function observe(
  db: Database,
  person: MetricsPerson,
  at: Date,
  inherited?: { first: Date; voice: Date | null; last: Date; partial: boolean }
) {
  const first = inherited?.first ?? at;
  const last = inherited?.last && inherited.last > at ? inherited.last : at;
  const registeredAt = inherited && person.namespace === 'account' ? at : null;
  await db
    .insertInto('metrics_person_milestones')
    .values({
      ...person,
      first_seen_at: first,
      first_voice_at: inherited?.voice ?? null,
      last_seen_at: last,
      registered_at: registeredAt,
      source_from: first,
      source_through: last,
      coverage_partial: inherited?.partial ?? true,
      account_first_seen_at: person.namespace === 'account' ? at : null,
      account_last_seen_at: person.namespace === 'account' ? at : null,
      account_source_from: person.namespace === 'account' ? at : null,
      account_source_through: person.namespace === 'account' ? at : null
    })
    .onConflict((conflict) =>
      conflict.columns(['namespace', 'person_id']).doUpdateSet({
        first_seen_at: sql`least(metrics_person_milestones.first_seen_at, excluded.first_seen_at)`,
        first_voice_at: sql`least(metrics_person_milestones.first_voice_at, excluded.first_voice_at)`,
        registered_at: sql`least(metrics_person_milestones.registered_at, excluded.registered_at)`,
        last_seen_at: sql`greatest(metrics_person_milestones.last_seen_at, excluded.last_seen_at)`,
        source_from: sql`least(metrics_person_milestones.source_from, excluded.source_from)`,
        source_through: sql`greatest(metrics_person_milestones.source_through, excluded.source_through)`,
        coverage_partial: sql`metrics_person_milestones.coverage_partial OR excluded.coverage_partial`,
        account_first_seen_at: sql`least(metrics_person_milestones.account_first_seen_at, excluded.account_first_seen_at)`,
        account_last_seen_at: sql`greatest(metrics_person_milestones.account_last_seen_at, excluded.account_last_seen_at)`,
        account_source_from: sql`least(metrics_person_milestones.account_source_from, excluded.account_source_from)`,
        account_source_through: sql`greatest(metrics_person_milestones.account_source_through, excluded.account_source_through)`
      })
    )
    .execute();
}

function activeAccount(db: Database, id: string) {
  return db
    .selectFrom('users')
    .select('id')
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .forShare()
    .executeTakeFirst();
}

export async function erasedAfter(db: Database, guestId: string, at: Date): Promise<boolean> {
  const marker = await db
    .selectFrom('metrics_guest_erasures')
    .select('erased_at')
    .where('guest_hash', '=', sql<Buffer>`sha256(convert_to(${guestId}, 'UTF8'))`)
    .where('erased_at', '>=', at)
    .executeTakeFirst();
  return Boolean(marker);
}

function coverageWeek(at: Date) {
  return calendarDate(moscowWeek(moscowDay(at.getTime())));
}

function markCapture(db: Database, at: Date) {
  return db
    .insertInto('metrics_conversion_coverage')
    .values({ week: coverageWeek(at), first_at: at, auxiliary_captures: 1 })
    .onConflict((conflict) =>
      conflict.column('week').doUpdateSet((eb) => ({
        first_at: sql`least(metrics_conversion_coverage.first_at, excluded.first_at)`,
        auxiliary_captures: eb('metrics_conversion_coverage.auxiliary_captures', '+', 1)
      }))
    )
    .execute();
}

function guestSighting(db: Database, guestId: string) {
  return db.selectFrom('metrics_guest_sightings').selectAll().where('guest_id', '=', guestId).executeTakeFirst();
}

function guestMilestone(db: Database, guestId: string) {
  return db
    .selectFrom('metrics_person_milestones')
    .selectAll()
    .where('namespace', '=', 'guest')
    .where('person_id', '=', guestId)
    .executeTakeFirst();
}

const NEW_GUESTS_PER_ADDRESS_DAY = 20;

async function admitIntakeGuest(db: Database, guestId: string, addressKey: string, at: Date) {
  await lockXact(db, lockKeys.metricsGuest(guestId));
  if (await erasedAfter(db, guestId, at)) return false;
  if (!(await guestSighting(db, guestId)) && !(await guestMilestone(db, guestId))) {
    const admitted = await db
      .insertInto('metrics_guest_intake_days')
      .values({ day: calendarDate(moscowDay(at.getTime())), address_key: addressKey, identities: 1 })
      .onConflict((conflict) =>
        conflict
          .columns(['day', 'address_key'])
          .doUpdateSet((eb) => ({
            identities: eb('metrics_guest_intake_days.identities', '+', 1)
          }))
          .where('metrics_guest_intake_days.identities', '<', NEW_GUESTS_PER_ADDRESS_DAY)
      )
      .returning('identities')
      .executeTakeFirst();
    if (!admitted) return false;
  }
  await db
    .insertInto('metrics_guest_sightings')
    .values({ guest_id: guestId, first_seen_at: at, at })
    .onConflict((conflict) =>
      conflict.column('guest_id').doUpdateSet({
        first_seen_at: sql`least(metrics_guest_sightings.first_seen_at, excluded.first_seen_at)`,
        at: sql`greatest(metrics_guest_sightings.at, excluded.at)`
      })
    )
    .execute();
  return true;
}

export async function observeGuestAction(db: Database, guestId: string, at: Date, voice: Date | null = null) {
  const sighting = await guestSighting(db, guestId);
  await observe(db, { namespace: 'guest', person_id: guestId }, at, {
    first: earlier(sighting?.first_seen_at, at) ?? at,
    last: later(sighting?.at, at) ?? at,
    voice,
    partial: true
  });
}

export function recordGuestAdmission(db: Database, guestId: string, at: Date) {
  return db.transaction().execute(async (trx) => {
    await boundConversionSql(trx);
    await lockXact(trx, lockKeys.metricsGuest(guestId));
    if (!(await erasedAfter(trx, guestId, at))) await observeGuestAction(trx, guestId, at, at);
  });
}

export function recordConversionIntake(
  db: Database,
  person: MetricsPerson | null,
  input: MetricsIntake,
  validRoomId: string,
  at: Date,
  addressKey: string
) {
  return db.transaction().execute(async (trx) => {
    await boundConversionSql(trx);
    const opensRoom = Boolean(validRoomId && (input.kind === 'link_open' || input.source === 'invite'));
    if (input.kind === 'link_open' && !opensRoom) return;
    if (person?.namespace === 'account') {
      if (!(await activeAccount(trx, person.person_id))) return;
      if (opensRoom) await lockXact(trx, lockKeys.metricsAccountLink(person.person_id, validRoomId));
    }
    if (person?.namespace === 'guest' && !(await admitIntakeGuest(trx, person.person_id, addressKey, at))) return;
    if (input.kind === 'sighting') {
      if (person) {
        if (person.namespace === 'account') await observe(trx, person, at);
        else if (await guestMilestone(trx, person.person_id)) await observeGuestAction(trx, person.person_id, at);
        if (input.source) {
          const source: EntrySource = input.source === 'invite' && !validRoomId ? 'unknown' : input.source;
          await trx
            .insertInto('metrics_entry_sources')
            .values({ ...person, at, source })
            .onConflict((conflict) => conflict.doNothing())
            .execute();
        }
      }
      await countIntake(trx, at, 'sighting', Boolean(person));
    }
    if (!opensRoom) return;
    if (person) {
      const link = await trx
        .selectFrom('metrics_strong_links')
        .select(['account_id', 'guest_id'])
        .where(person.namespace === 'account' ? 'account_id' : 'guest_id', '=', person.person_id)
        .where('at', '<=', at)
        .executeTakeFirst();
      if (link && person.namespace === 'guest') {
        await lockXact(trx, lockKeys.metricsAccountLink(link.account_id, validRoomId));
      }
      const previous = await trx
        .selectFrom('metrics_link_opens')
        .select('at')
        .where((eb) =>
          eb.or([
            eb.and([eb('namespace', '=', person.namespace), eb('person_id', '=', person.person_id)]),
            ...(link
              ? [
                  eb.and([eb('namespace', '=', 'account'), eb('person_id', '=', link.account_id)]),
                  eb.and([eb('namespace', '=', 'guest'), eb('person_id', '=', link.guest_id)])
                ]
              : [])
          ])
        )
        .where('room_id', '=', validRoomId)
        .where('starts_window', '=', true)
        .where('at', '>', new Date(+at - ENTRY_WINDOW_MS - LINK_DELAY_MS))
        .orderBy('at', 'desc')
        .executeTakeFirst();
      const previousEnd = previous ? +previous.at + ENTRY_WINDOW_MS : -Infinity;
      if (previousEnd > +at) return;
      await trx
        .insertInto('metrics_link_opens')
        .values({
          ...person,
          room_id: validRoomId,
          at,
          attempt_from: new Date(Math.max(+at - LINK_DELAY_MS, previousEnd))
        })
        .onConflict((conflict) => conflict.doNothing())
        .execute();
      if (person.namespace === 'guest') await observeGuestAction(trx, person.person_id, at);
      else await observe(trx, person, at);
    }
    await countIntake(trx, at, 'link', Boolean(person));
  });
}

export function recordVoiceAttempt(db: Database, person: MetricsPerson | null, roomId: string, at: Date) {
  return db.transaction().execute(async (trx) => {
    await boundConversionSql(trx);
    if (person) {
      if (person.namespace === 'guest') {
        await lockXact(trx, lockKeys.metricsGuest(person.person_id));
        if (await erasedAfter(trx, person.person_id, at)) return;
      } else if (!(await activeAccount(trx, person.person_id))) return;
      await trx
        .insertInto('metrics_voice_attempts')
        .values({ ...person, room_id: roomId, at })
        .onConflict((conflict) => conflict.doNothing())
        .execute();
    }
    await countIntake(trx, at, 'attempt', Boolean(person));
  });
}

function countIntake(db: Database, at: Date, kind: 'sighting' | 'attempt' | 'link', identified: boolean) {
  const [total, known] = (
    {
      sighting: ['sightings', 'identified_sightings'],
      attempt: ['attempts', 'identified_attempts'],
      link: ['link_opens', 'identified_link_opens']
    } as const
  )[kind];
  return db
    .insertInto('metrics_conversion_coverage')
    .values({ week: coverageWeek(at), first_at: at, [total]: 1, [known]: Number(identified) })
    .onConflict((conflict) =>
      conflict.column('week').doUpdateSet((eb) => ({
        first_at: sql`least(metrics_conversion_coverage.first_at, excluded.first_at)`,
        [total]: eb(`metrics_conversion_coverage.${total}`, '+', 1),
        [known]: eb(`metrics_conversion_coverage.${known}`, '+', Number(identified))
      }))
    )
    .execute();
}

/** Called inside a savepoint in the transaction that creates the account. */
export async function captureRegistration(
  db: Database,
  accountId: string,
  submittedGuestId: string,
  at: Date
): Promise<boolean> {
  const guestId = normalizeGuestId(submittedGuestId);
  const canClaim =
    guestId && (await tryLockXact(db, lockKeys.metricsGuestClaim(guestId))) && !(await erasedAfter(db, guestId, at));
  const guest = canClaim ? await guestMilestone(db, guestId) : undefined;
  const stays = canClaim
    ? await db
        .selectFrom('voice_sessions')
        .select([
          sql<Date | null>`min(coalesce(metrics_admitted_at, joined_at))`.as('first'),
          sql<Date | null>`max(coalesce(metrics_left_at, left_at))`.as('last')
        ])
        .where('guest_id', '=', guestId)
        .where('user_id', 'is', null)
        .where('joined_at', '<=', at)
        .where((eb) => eb.or([eb('metrics_admission_tracked', '=', false), eb('metrics_admitted_at', 'is not', null)]))
        .executeTakeFirst()
    : undefined;

  let claimed = false;
  if (guest || stays?.first) {
    const link = await db
      .insertInto('metrics_strong_links')
      .values({ guest_id: guestId, account_id: accountId, at })
      .onConflict((conflict) => conflict.column('guest_id').doNothing())
      .returning('guest_id')
      .executeTakeFirst();
    claimed = Boolean(link);
  }

  if (claimed) {
    const sighting = await guestSighting(db, guestId);
    const first = earlier(earlier(guest?.first_seen_at, stays?.first), sighting?.first_seen_at) ?? at;
    const voice = earlier(guest?.first_voice_at, stays?.first);
    await observe(db, { namespace: 'account', person_id: accountId }, at, {
      first,
      voice,
      last: later(later(stays?.last, guest?.last_seen_at), sighting?.at) ?? at,
      partial: guest?.coverage_partial ?? true
    });
  }

  const source = claimed
    ? await db
        .selectFrom('metrics_entry_sources')
        .select('source')
        .where('namespace', '=', 'guest')
        .where('person_id', '=', guestId)
        .where('at', '>=', new Date(at.getTime() - ENTRY_WINDOW_MS))
        .where('at', '<=', at)
        .orderBy('at')
        .limit(1)
        .executeTakeFirst()
    : undefined;
  await db
    .insertInto('metrics_registration_sources')
    .values({ account_id: accountId, at, source: source?.source ?? 'unknown' })
    .execute();
  return claimed;
}

function earlier(a?: Date | null, b?: Date | null): Date | null {
  return a && b ? (a < b ? a : b) : (a ?? b ?? null);
}

function later(a?: Date | null, b?: Date | null): Date | null {
  return a && b ? (a > b ? a : b) : (a ?? b ?? null);
}

export function recordWeakLink(db: Database, guestId: string, accountId: string, at: Date) {
  return db.transaction().execute(async (trx) => {
    await boundConversionSql(trx);
    if (!(await activeAccount(trx, accountId)) || !(await tryLockXact(trx, lockKeys.metricsGuest(guestId)))) return;
    if (await erasedAfter(trx, guestId, at)) return;
    const written = await trx
      .insertInto('metrics_weak_links')
      .values({ guest_id: guestId, account_id: accountId, at })
      .onConflict((conflict) => conflict.doNothing())
      .executeTakeFirst();
    if (written.numInsertedOrUpdatedRows) await markCapture(trx, at);
  });
}

export function recordRoomCreator(db: Database, roomId: string, person: MetricsPerson | null, at: Date) {
  return db.transaction().execute(async (trx) => {
    await boundConversionSql(trx);
    if (person?.namespace === 'account' && !(await activeAccount(trx, person.person_id))) return;
    if (person?.namespace === 'guest') {
      if (!(await tryLockXact(trx, lockKeys.metricsGuest(person.person_id)))) return;
      if (await erasedAfter(trx, person.person_id, at)) return;
    }
    const written = await trx
      .insertInto('metrics_room_creators')
      .values({ room_id: roomId, namespace: person?.namespace ?? null, person_id: person?.person_id ?? null, at })
      .onConflict((conflict) => conflict.column('room_id').doNothing())
      .executeTakeFirst();
    if (!written.numInsertedOrUpdatedRows) return;
    if (person?.namespace === 'guest') await observeGuestAction(trx, person.person_id, at);
    await markCapture(trx, at);
  });
}

export async function eraseGuestConversion(db: Database, guestId: string) {
  await sql`SET LOCAL voiceroom.metrics_erasure = 'on'`.execute(db);
  await db.deleteFrom('metrics_guest_sightings').where('guest_id', '=', guestId).execute();
  await db.deleteFrom('metrics_link_opens').where('namespace', '=', 'guest').where('person_id', '=', guestId).execute();
  await db
    .deleteFrom('metrics_voice_attempts')
    .where('namespace', '=', 'guest')
    .where('person_id', '=', guestId)
    .execute();
  await db
    .deleteFrom('metrics_entry_sources')
    .where('namespace', '=', 'guest')
    .where('person_id', '=', guestId)
    .execute();
  await db
    .deleteFrom('metrics_room_creators')
    .where('namespace', '=', 'guest')
    .where('person_id', '=', guestId)
    .execute();
  await db
    .updateTable('metrics_link_opens')
    .set({ creator_namespace: null, creator_ref: null })
    .where('creator_namespace', '=', 'guest')
    .where('creator_ref', '=', guestId)
    .execute();
  await db.deleteFrom('metrics_weak_links').where('guest_id', '=', guestId).execute();
  const link = await db
    .deleteFrom('metrics_strong_links')
    .where('guest_id', '=', guestId)
    .returning('account_id')
    .executeTakeFirst();
  if (link) {
    await db.deleteFrom('metrics_registration_sources').where('account_id', '=', link.account_id).execute();
    await db
      .updateTable('metrics_person_milestones')
      .set({
        first_seen_at: sql`coalesce(account_first_seen_at, registered_at, first_seen_at)`,
        last_seen_at: sql`coalesce(account_last_seen_at, registered_at, last_seen_at)`,
        source_from: sql`coalesce(account_source_from, registered_at, source_from)`,
        source_through: sql`coalesce(account_source_through, registered_at, source_through)`,
        first_voice_at: sql`account_first_voice_at`
      })
      .where('namespace', '=', 'account')
      .where('person_id', '=', link.account_id)
      .execute();
  }
}
