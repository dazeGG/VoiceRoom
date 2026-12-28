import { clientKind } from '@voiceroom/shared/account-security';
import type { Database } from '../../platform/db/kysely.ts';
import { DomainError } from '../../platform/http/domain-error.ts';
import { isRTester } from './r-access.repository.ts';

export type RAccess = 'open' | 'testers';

export function requiresRAccess(access: RAccess, userAgent?: string): boolean {
  return access === 'testers' && clientKind(userAgent) === 'desktop_rust';
}

export function rTestClosed() {
  return new DomainError('r_test_closed', 403, 'Закрытый тест VoiceRoom R');
}

export async function requireRTester(db: Database, userId: string, access: RAccess, userAgent?: string) {
  if (requiresRAccess(access, userAgent) && !(await isRTester(db, userId))) throw rTestClosed();
}
