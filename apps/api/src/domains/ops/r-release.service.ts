// The build of VoiceRoom R to offer, from the signed manifest of the download
// server: `{ manifest: "<JSON string>", signature: "<hex>" }`. The signature is
// checked by R's updater, which holds the key; here only a link to a file of
// that same server is passed through.

import type { Logger } from 'pino';
import { Value } from 'typebox/value';
import { RBetaInvitation } from '@voiceroom/shared/contracts/r-beta';
import { isRecord, textOf } from '@voiceroom/shared/guards';
import { LOG_EVENTS } from '../../lib/log-events.ts';
import { createReleaseCache } from './release-cache.service.ts';

export type RDownload = NonNullable<RBetaInvitation['download']>;

export const R_MANIFEST_MAX_BYTES = 64 * 1024;
const RETRY_AFTER_MS = 60_000;

export function readRManifest(body: unknown, manifestUrl: string): RDownload {
  const manifest: unknown = isRecord(body) ? JSON.parse(textOf(body.manifest) || 'null') : null;
  const files = isRecord(manifest) && manifest.app === 'voiceroom-windows' ? manifest.files : null;
  const file = isRecord(files) ? files['win-x64'] : null;
  const list = new URL(manifestUrl);
  const url = isRecord(file) && textOf(file.url) ? URL.parse(textOf(file.url), list) : null;
  if (!url || url.origin !== list.origin || url.username || url.password)
    throw new Error('The manifest of VoiceRoom R names no file on its own server');
  const download = {
    version: isRecord(manifest) ? manifest.version : undefined,
    url: url.href,
    size: isRecord(file) ? file.size : undefined
  };
  if (!Value.Check(RBetaInvitation.properties.download, download) || !download)
    throw new Error('The manifest of VoiceRoom R is malformed');
  return download;
}

async function readLimited(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  if (!reader) throw new Error('The manifest of VoiceRoom R is empty');
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    size += part.value.byteLength;
    if (size > R_MANIFEST_MAX_BYTES) {
      await reader.cancel();
      throw new Error('The manifest of VoiceRoom R is too large');
    }
    chunks.push(part.value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createRReleaseService(options: {
  url: string;
  cacheMs: number;
  timeoutMs: number;
  logger: Pick<Logger, 'warn'>;
  fetch?: typeof fetch;
  now?: () => number;
}) {
  const fetchImpl = options.fetch ?? fetch;
  const cached = createReleaseCache({
    async load() {
      const response = await fetchImpl(options.url, {
        headers: { Accept: 'application/json' },
        // A redirect could lead to another host.
        redirect: 'error',
        signal: AbortSignal.timeout(options.timeoutMs)
      });
      if (!response.ok) throw new Error(`The download server responded ${response.status}`);
      return readRManifest(JSON.parse(await readLimited(response)), options.url);
    },
    cacheMs: options.cacheMs,
    retryAfterMs: RETRY_AFTER_MS,
    ...(options.now && { now: options.now })
  });

  /** Null while there is no build to offer. */
  async function latest(): Promise<RDownload | null> {
    const result = await cached();
    if (result.status === 'ok') return result.value;
    options.logger.warn(
      { evt: LOG_EVENTS.R_RELEASE_FETCH_FAILED, err: result.error },
      'failed to fetch the manifest of VoiceRoom R'
    );
    return null;
  }

  return { latest };
}

export type RReleaseService = ReturnType<typeof createRReleaseService>;
