import { MAX_PEOPLE_DAYS, type PeopleQuery } from '@voiceroom/shared/contracts/metrics';
import type { Database, DatabaseTransaction } from '../../platform/db/kysely.ts';
import type { StaffCheck } from '../staff/staff-check.ts';
import { auditPersonRead } from './admin-action.repository.ts';
import { moscowMidnight } from './metrics-calendar.policy.ts';
import { CONVERSION_KEEP_MS } from './metrics-conversion-history.repository.ts';
import { reportDays } from './metrics-range.policy.ts';
import { listPeople, readPerson, resolveAccountRef } from './people.repository.ts';

export function createPeopleService({
  database,
  staff,
  secret,
  now = Date.now
}: {
  database: () => Database;
  staff: StaffCheck;
  secret: () => string;
  now?: () => number;
}) {
  const window = () => {
    const asOf = new Date(now());
    return { asOf, cutoff: new Date(asOf.getTime() - CONVERSION_KEEP_MS), secret: secret() };
  };

  async function list(actor: string, query: PeopleQuery) {
    if (!(await staff.can(actor, 'people.view'))) return null;
    const period = window();
    const { from, to, start, end } = reportDays(query, period.asOf, 30, MAX_PEOPLE_DAYS);
    const page = await listPeople(
      database(),
      query,
      period,
      new Date(moscowMidnight(start)),
      new Date(moscowMidnight(end + 1))
    );
    return { from, to, ...page };
  }

  async function audited<T>(actor: string, ref: string, read: (trx: DatabaseTransaction) => Promise<T>) {
    if (!(await staff.can(actor, 'people.view'))) return null;
    const period = window();
    return database()
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        const result = await read(trx);
        if (!result) return undefined;
        await auditPersonRead(trx, actor, ref, period.asOf);
        return result;
      });
  }

  function detail(actor: string, ref: string) {
    return audited(actor, ref, (trx) => readPerson(trx, ref, window()));
  }

  async function accountId(actor: string, ref: string) {
    return (await audited(actor, ref, (trx) => resolveAccountRef(trx, ref, secret()))) ?? null;
  }

  return { list, detail, accountId };
}
