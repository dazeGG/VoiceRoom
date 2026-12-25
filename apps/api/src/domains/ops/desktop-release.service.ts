// The latest desktop builds, from the list the download server keeps, cached.
// The browser downloads and runs what an asset URL points at, so only files of
// that same server are ever passed through.

import type { Logger } from 'pino';
import type { DesktopRelease as DesktopReleaseAnswer } from '@voiceroom/shared/contracts/ops';
import { isRecord, textOf } from '@voiceroom/shared/guards';
import { LOG_EVENTS } from '../../lib/log-events.ts';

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

function readAsset(value: unknown, listUrl: string): DesktopRelease['assets']['win-x64'] {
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
      'win-x64': readAsset(json.assets['win-x64'], listUrl)
    }
  };
}

export function createDesktopReleaseService(options: DesktopReleaseServiceOptions) {
  const fetchImpl = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  let cache: { at: number; release: DesktopRelease | null } = { at: 0, release: null };
  let inFlight: Promise<DesktopRelease> | null = null;

  async function fetchLatest(): Promise<DesktopRelease> {
    const response = await fetchImpl(options.url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(options.timeoutMs)
    });
    if (!response.ok) throw new Error(`The download server responded ${response.status}`);
    const json: unknown = await response.json();
    return normalizeRelease(json, options.url);
  }

  async function latest(): Promise<DesktopReleaseResult> {
    const at = now();
    if (cache.release && at - cache.at < options.cacheMs) {
      return { status: 'ok', release: cache.release, cacheControl: 'public, max-age=300' };
    }
    try {
      inFlight ??= fetchLatest().finally(() => {
        inFlight = null;
      });
      const release = await inFlight;
      cache = { at, release };
      return { status: 'ok', release, cacheControl: 'public, max-age=300' };
    } catch (error) {
      // Serve stale metadata if we have any; the binaries are still valid.
      if (cache.release) return { status: 'ok', release: cache.release, cacheControl: 'public, max-age=60' };
      options.logger.warn(
        { evt: LOG_EVENTS.DESKTOP_RELEASE_FETCH_FAILED, err: error },
        'failed to fetch the list of desktop builds'
      );
      return { status: 'unavailable' };
    }
  }

  return { latest };
}

export type DesktopReleaseService = ReturnType<typeof createDesktopReleaseService>;
