import crypto from 'node:crypto';

const APPLE_PUSH_HOST = 'web.push.apple.com';
const EXACT_PUSH_HOSTS = new Set(['fcm.googleapis.com', 'updates.push.services.mozilla.com', APPLE_PUSH_HOST]);

function isAllowedPushHost(hostname: string): boolean {
  return (
    EXACT_PUSH_HOSTS.has(hostname) || hostname === 'notify.windows.com' || hostname.endsWith('.notify.windows.com')
  );
}

function cleanPushEndpoint(value: unknown): string | null {
  const endpoint = typeof value === 'string' ? value.trim() : '';
  if (!endpoint || endpoint.length > 4096) return null;

  try {
    const url = new URL(endpoint);
    const hostname = url.hostname.toLowerCase();
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      url.hash ||
      hostname.endsWith('.') ||
      !isAllowedPushHost(hostname)
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}

/** For an endpoint cleanPushEndpoint accepted. */
function isApplePushEndpoint(endpoint: string): boolean {
  return new URL(endpoint).hostname === APPLE_PUSH_HOST;
}

function describePushEndpoint(value: unknown): { pushHost: string; pushEndpointHash: string } {
  const endpoint = typeof value === 'string' ? value : '';
  let pushHost = 'invalid';
  try {
    const hostname = new URL(endpoint).hostname.toLowerCase();
    pushHost = isAllowedPushHost(hostname) ? hostname : 'rejected';
  } catch {
    // Keep invalid endpoint details out of logs.
  }
  return {
    pushHost,
    pushEndpointHash: crypto.createHash('sha256').update(endpoint).digest('hex').slice(0, 16)
  };
}

export { cleanPushEndpoint, describePushEndpoint, isApplePushEndpoint };
