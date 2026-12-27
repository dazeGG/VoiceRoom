// The manifest of VoiceRoom R: only a well-formed one naming a file of its own
// server gives a download, it is cached, and every failure answers null.

import test from 'node:test';
import assert from 'node:assert/strict';

import { createRReleaseService, R_MANIFEST_MAX_BYTES } from '../../../src/domains/ops/r-release.service.ts';

const URL_OF_MANIFEST = 'https://dl.example/windows/latest.json';
const inner = {
  app: 'voiceroom-windows',
  version: '1.2.3',
  minVersion: '1.0.0',
  files: { 'win-x64': { url: 'VoiceRoom-1.2.3.exe', sha256: 'aa', size: 1234 } }
};
const outer = (manifest: unknown) => JSON.stringify({ manifest: JSON.stringify(manifest), signature: 'ab12' });
const download = { version: '1.2.3', url: 'https://dl.example/windows/VoiceRoom-1.2.3.exe', size: 1234 };

function serviceOf(answer: () => Response | Promise<Response>, now = () => 0) {
  const calls: (RequestInit | undefined)[] = [];
  const warnings: unknown[] = [];
  const service = createRReleaseService({
    url: URL_OF_MANIFEST,
    cacheMs: 1000,
    timeoutMs: 20,
    now,
    logger: { warn: (entry: unknown) => void warnings.push(entry) },
    fetch: async (_url, init) => {
      calls.push(init);
      return answer();
    }
  });
  return { service, calls, warnings };
}

test('the build of the manifest is offered, resolved against its address, and cached', async () => {
  let at = 0;
  let body = outer(inner);
  const { service, calls } = serviceOf(
    () => new Response(body),
    () => at
  );

  assert.deepEqual(await service.latest(), download);
  assert.deepEqual(await service.latest(), download);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.redirect, 'error');

  // A later failure keeps the last build on offer.
  at = 5000;
  body = 'gone';
  assert.deepEqual(await service.latest(), download);
  assert.equal(calls.length, 2);
});

const withFile = (file: object) => ({ ...inner, files: { 'win-x64': { ...inner.files['win-x64'], ...file } } });
const refused: Record<string, () => Response> = {
  'an error status': () => new Response('', { status: 503 }),
  'a body that is not JSON': () => new Response('<html>'),
  'no inner manifest': () => new Response(JSON.stringify({ signature: 'ab' })),
  'another app': () => new Response(outer({ ...inner, app: 'voiceroom-mac' })),
  'no Windows file': () => new Response(outer({ ...inner, files: {} })),
  'a file on another host': () => new Response(outer(withFile({ url: 'https://evil.example/a.exe' }))),
  'a file over plain HTTP': () => new Response(outer(withFile({ url: 'http://dl.example/a.exe' }))),
  'a protocol-relative file': () => new Response(outer(withFile({ url: '//evil.example/a.exe' }))),
  'no size': () => new Response(outer(withFile({ size: 0 }))),
  'a version that is not one': () => new Response(outer({ ...inner, version: 'latest' })),
  'a manifest over the size limit': () => new Response(outer(inner) + ' '.repeat(R_MANIFEST_MAX_BYTES))
};

for (const [name, answer] of Object.entries(refused))
  test(`nothing is offered for ${name}`, async () => {
    const { service, warnings } = serviceOf(answer);
    assert.equal(await service.latest(), null);
    assert.equal(warnings.length, 1);
  });

test('a server that does not answer in time gives nothing, and is asked again only later', async () => {
  let at = 0;
  let calls = 0;
  const service = createRReleaseService({
    url: URL_OF_MANIFEST,
    cacheMs: 1000,
    timeoutMs: 20,
    now: () => at,
    logger: { warn() {} },
    fetch: (_url, init) => {
      calls += 1;
      return new Promise((_resolve, reject) => {
        const keepAlive = setTimeout(() => {}, 1000);
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(keepAlive);
          reject(new Error('timed out'));
        });
      });
    }
  });

  assert.equal(await service.latest(), null);
  assert.equal(await service.latest(), null);
  assert.equal(calls, 1);
  at = 61_000;
  assert.equal(await service.latest(), null);
  assert.equal(calls, 2);
});
