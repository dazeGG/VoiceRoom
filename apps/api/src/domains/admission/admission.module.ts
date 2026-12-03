// The LiveKit credential side of admission: the gate credential boundary
// (issued, verified and revoked against the room store) and the provider that
// hands a joining peer its LiveKit token and gate credential.

import type { GateCredentialRepository } from './gate-credential.repository.ts';
import { createCredentialBoundaryService } from './credential-boundary.service.ts';
import { createLiveKitCredentialProvider } from './livekit-credential-provider.ts';
import type { LiveKitTarget } from './livekit-config.ts';
type LiveKitConfig = { enabled: boolean; apiKey: string; apiSecret: string; gateUrl: string };

/** The boundary, or null without a 32-byte gate secret. */
export function createGateCredentialBoundary({
  store,
  secret,
  credentialTtlSeconds
}: {
  store: GateCredentialRepository;
  secret: string;
  credentialTtlSeconds: number;
}) {
  if (secret.length < 32) return null;
  return createCredentialBoundaryService({ roomStore: store, secret, credentialTtlMs: credentialTtlSeconds * 1000 });
}

/** The provider, or null while LiveKit is off or there is no boundary. */
export function createLiveKitProvider({
  boundary,
  livekit,
  tokenTtlSeconds,
  roomPrefix,
  resolveTarget
}: {
  boundary: ReturnType<typeof createGateCredentialBoundary>;
  livekit: LiveKitConfig;
  tokenTtlSeconds: number;
  roomPrefix?: string | undefined;
  resolveTarget?: ((roomId: string) => Promise<LiveKitTarget>) | undefined;
}) {
  if (!boundary || !livekit.enabled) return null;
  return createLiveKitCredentialProvider({
    apiKey: livekit.apiKey,
    apiSecret: livekit.apiSecret,
    boundary,
    gateUrl: livekit.gateUrl,
    tokenTtlSeconds,
    roomPrefix,
    resolveTarget
  });
}
