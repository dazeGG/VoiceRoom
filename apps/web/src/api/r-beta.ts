import { RBetaInvitation } from '@voiceroom/shared/contracts/r-beta';
import { api } from './client';

export type { RBetaInvitation };

/** Whether this person may be invited to the closed test of VoiceRoom R. */
export function fetchRBetaInvitation(): Promise<RBetaInvitation> {
  return api.get('/api/r-beta', RBetaInvitation);
}
