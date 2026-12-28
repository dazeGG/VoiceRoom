// The account store the app composes: one object over the account repositories
// (users, sessions, recovery codes, sign-in history) for the registry and test
// overrides. Domain code depends on the repository it uses, not on this.

import type { RAccess } from '../domains/r-beta/r-access.policy.ts';
import type pg from 'pg';
import { createLoginEventRepository } from '../domains/account/login-event.repository.ts';
import { createRecoveryCodeRepository } from '../domains/account/recovery-code.repository.ts';
import { createSessionRepository } from '../domains/account/session.repository.ts';
import { createUserRepository } from '../domains/account/user.repository.ts';
import type { UserStoreLogger } from '../domains/account/user-records.ts';

function createUserStore({
  logger,
  pool,
  rAccess,
  sessionTtlMs
}: {
  logger?: UserStoreLogger | undefined;
  pool: pg.Pool;
  rAccess?: RAccess | undefined;
  sessionTtlMs?: number | undefined;
}) {
  return {
    ...createUserRepository({ pool, logger }),
    ...createSessionRepository({ pool, sessionTtlMs, logger, rAccess: rAccess ?? 'open' }),
    ...createRecoveryCodeRepository({ pool, rAccess: rAccess ?? 'open' }),
    ...createLoginEventRepository({ pool })
  };
}

export { createUserStore };
export type UserStore = ReturnType<typeof createUserStore>;
