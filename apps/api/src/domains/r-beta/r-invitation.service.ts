// Whether to invite a person or a guest to try VoiceRoom R, and what may be
// promised: only numbers the operator has set, and only with a build to offer.

import type { RBetaInvitation } from '@voiceroom/shared/contracts/r-beta';
import { normalizeLogin } from '@voiceroom/shared/validation';
import type { RReleaseService } from '../ops/r-release.service.ts';

export interface RBetaSettings {
  invites: 'off' | 'listed' | 'all';
  logins: readonly string[];
  gain: RBetaInvitation['gain'];
}

const NOTHING: RBetaInvitation = {
  ok: true,
  invite: false,
  gain: { voiceCpu: null, streamCpu: null, voiceMemoryMb: null, streamMemoryMb: null },
  download: null
};

export function createRInvitationService(deps: {
  settings: RBetaSettings;
  release: Pick<RReleaseService, 'latest'>;
  /** Null without a database: then nobody signed in is invited. */
  usage(): { hasUsedR(userId: string): Promise<boolean> } | null;
}) {
  const logins = new Set(deps.settings.logins.map(normalizeLogin).filter(Boolean));

  async function isInvited(user: { id: string; login: string } | null): Promise<boolean> {
    // R has no guest sign-in, so a guest is invited only when everyone is.
    if (!user) return deps.settings.invites === 'all';
    if (deps.settings.invites === 'listed' && !logins.has(normalizeLogin(user.login))) return false;
    const usage = deps.usage();
    return Boolean(usage) && !(await usage?.hasUsedR(user.id));
  }

  return async (user: { id: string; login: string } | null): Promise<RBetaInvitation> => {
    if (deps.settings.invites === 'off') return NOTHING;
    const download = await deps.release.latest();
    return { ok: true, invite: download !== null && (await isInvited(user)), gain: deps.settings.gain, download };
  };
}

export type RInvitationService = ReturnType<typeof createRInvitationService>;
