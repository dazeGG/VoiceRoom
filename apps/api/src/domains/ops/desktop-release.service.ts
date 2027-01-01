// The latest desktop builds, from the list the download server keeps, cached.
// The browser downloads and runs what an asset URL points at, so only files of
// that same server are ever passed through.

import type { Logger } from 'pino';
import type { DesktopAsset, DesktopRelease as DesktopReleaseAnswer } from '@voiceroom/shared/contracts/ops';
import { isRecord, textOf } from '@voiceroom/shared/guards';
import { LOG_EVENTS } from '../../lib/log-events.ts';
import { createReleaseCache } from './release-cache.service.ts';

export type DesktopRelease = Omit<DesktopReleaseAnswer, 'ok'>;

export type DesktopReleaseResult =
  { status: 'ok'; release: DesktopRelease; cacheControl: string } | { status: 'unavailable' };

export interface DesktopReleaseServiceOptions {
  /** The list: `{ version, assets: { 'win-x64': { version, url, size }, … } }`, addresses relative to it. */
  url: string;
  cacheMs: number;
  timeoutMs: number;
  logger: Pick<Logger, 'warn'>;
  fetch?: typeof fetch;
  now?: () => number;
}

function readAsset(value: unknown, listUrl: string): DesktopAsset {
  if (!isRecord(value) || !textOf(value.url)) return null;
  const list = new URL(listUrl);
  const url = URL.parse(textOf(value.url), list);
  if (!url || url.origin !== list.origin) return null;
  const version = textOf(value.version);
  return { url: url.href, size: Number(value.size) || 0, ...(version ? { version } : {}) };
}

export function normalizeRelease(json: unknown, listUrl: string): DesktopRelease {
  const version = isRecord(json) ? textOf(json.version) : '';
  if (!isRecord(json) || !version || !isRecord(json.assets)) throw new Error('The list of desktop builds is malformed');
  return {
    version,
    // Kept for clients that still expect it.
    htmlUrl: '',
    assets: {
      'mac-arm64': readAsset(json.assets['mac-arm64'], listUrl),
      'mac-x64': readAsset(json.assets['mac-x64'], listUrl),
      'win-x64': readAsset(json.assets['win-x64'], listUrl),
      'linux-x64': readAsset(json.assets['linux-x64'], listUrl)
    }
  };
}

export function createDesktopReleaseService(options: DesktopReleaseServiceOptions) {
  const fetchImpl = options.fetch ?? fetch;

  async function fetchLatest(): Promise<DesktopRelease> {
    const response = await fetchImpl(options.url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(options.timeoutMs)
    });
    if (!response.ok) throw new Error(`The download server responded ${response.status}`);
    const json: unknown = await response.json();
    return normalizeRelease(json, options.url);
  }

  const cached = createReleaseCache({
    load: fetchLatest,
    cacheMs: options.cacheMs,
    ...(options.now && { now: options.now })
  });

  async function latest(): Promise<DesktopReleaseResult> {
    const result = await cached();
    if (result.status === 'ok')
      return { status: 'ok', release: result.value, cacheControl: `public, max-age=${result.stale ? 60 : 300}` };
    options.logger.warn(
      { evt: LOG_EVENTS.DESKTOP_RELEASE_FETCH_FAILED, err: result.error },
      'failed to fetch the list of desktop builds'
    );
    return { status: 'unavailable' };
  }

  return { latest };
}

export type DesktopReleaseService = ReturnType<typeof createDesktopReleaseService>;
