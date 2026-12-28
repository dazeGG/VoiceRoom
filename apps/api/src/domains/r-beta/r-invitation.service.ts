import type { RBetaInvitation } from '@voiceroom/shared/contracts/r-beta';
import type { RAccess } from './r-access.policy.ts';

export function createRInvitationService(deps: {
  access: RAccess;
  invites: 'off' | 'on';
  eligibility(): { canApply(userId: string): Promise<boolean> } | null;
}) {
  return async (userId: string | null): Promise<RBetaInvitation> => ({
    ok: true,
    apply:
      deps.access === 'testers' && deps.invites === 'on' && userId !== null
        ? ((await deps.eligibility()?.canApply(userId)) ?? false)
        : false,
    invite: false,
    gain: { voiceCpu: null, streamCpu: null, voiceMemoryMb: null, streamMemoryMb: null },
    download: null
  });
}

export type RInvitationService = ReturnType<typeof createRInvitationService>;
