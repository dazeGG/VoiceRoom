import { Type, type Static } from 'typebox';
import { Nullable } from '@voiceroom/shared/contracts/http';
import { api } from './client';

// The legacy web invitation also reads responses from older API releases.
const RBetaInvitation = Type.Object({
  ok: Type.Literal(true),
  invite: Type.Boolean(),
  gain: Type.Object({
    voiceCpu: Nullable(Type.Number({ minimum: 1 })),
    streamCpu: Nullable(Type.Number({ minimum: 1 })),
    voiceMemoryMb: Nullable(Type.Number({ minimum: 1 })),
    streamMemoryMb: Nullable(Type.Number({ minimum: 1 }))
  }),
  download: Nullable(
    Type.Object({
      version: Type.String({ maxLength: 32, pattern: '^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$' }),
      url: Type.String(),
      size: Type.Integer({ minimum: 1 })
    })
  )
});
type RBetaInvitation = Static<typeof RBetaInvitation>;

export type { RBetaInvitation };

/** Whether this person may be invited to VoiceRoom R, and what may be promised to them. */
export function fetchRBetaInvitation(): Promise<RBetaInvitation> {
  return api.get('/api/r-beta', RBetaInvitation);
}
