import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { request, type IncomingHttpHeaders } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const image = process.env.CADDY_TEST_IMAGE;
const sandbox = "sandbox; default-src 'none'";

test('the edge preserves the sandbox CSP on chat and support downloads', { skip: !image }, async (t) => {
  assert.ok(image);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-caddy-chat-files-'));
  const name = `vr-caddy-chat-files-${randomUUID()}`;
  const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', timeout: 30_000 }).trim();
  t.after(() => {
    spawnSync('docker', ['rm', '-fv', name], { timeout: 30_000 });
    fs.rmSync(root, { recursive: true, force: true });
  });

  const config = fs.readFileSync(new URL('../../Caddyfile', import.meta.url), 'utf8');
  // The fake upstream and the edge share the container. The edge still uses
  // its production route and response header rules.
  fs.writeFileSync(
    path.join(root, 'Caddyfile'),
    `${config}
http://:3000 {
  @download path /api/media/attachments/*/file /api/admin/support/attachments/*/file
  header @download Content-Security-Policy "${sandbox}"
  respond "upstream" 200
}
`
  );
  fs.writeFileSync(path.join(root, 'csp.caddy'), 'Content-Security-Policy "default-src \'self\'"\n');
  for (const filename of ['admin-csp.caddy', 'widget-csp.caddy']) {
    fs.copyFileSync(new URL('../../config/caddy/admin-csp.caddy', import.meta.url), path.join(root, filename));
  }
  docker(
    'run',
    '-d',
    '--name',
    name,
    '-p',
    '127.0.0.1::80',
    '--add-host',
    'api:127.0.0.1',
    '-e',
    'SITE_SCHEME=http://',
    '-e',
    'DOMAIN=web.test',
    '-e',
    'ADMIN_DOMAIN=admin.test',
    '-e',
    'LIVEKIT_DOMAIN=rtc.test',
    '-v',
    `${root}:/etc/caddy:ro`,
    image
  );
  const address = docker('port', name, '80/tcp');
  const get = (host: string, pathname: string) =>
    new Promise<IncomingHttpHeaders>((resolve, reject) => {
      const req = request(`http://${address}${pathname}`, { headers: { Host: host } }, (res) => {
        res.resume();
        if (res.statusCode === 200) resolve(res.headers);
        else reject(new Error(`Unexpected status ${res.statusCode}`));
      });
      req.once('error', reject);
      req.setTimeout(2000, () => req.destroy(new Error('Caddy request timed out')));
      req.end();
    });
  let download: IncomingHttpHeaders | undefined;
  for (let attempt = 0; attempt < 30 && !download; attempt += 1) {
    try {
      download = await get('web.test', '/api/media/attachments/id/file');
    } catch {
      await delay(100);
    }
  }
  if (!download) assert.fail(docker('logs', name));
  assert.equal(download['content-security-policy'], sandbox);
  assert.equal(download['x-content-type-options'], 'nosniff');
  const support = await get('admin.test', '/api/admin/support/attachments/id/file');
  assert.equal(support['content-security-policy'], sandbox);
  assert.equal(support['x-content-type-options'], 'nosniff');
  const webPreview = await get('web.test', '/api/media/attachments/id/preview');
  assert.equal(webPreview['content-security-policy'], "default-src 'self'");
  const supportPreview = await get('admin.test', '/api/admin/support/attachments/id/preview');
  const supportPolicy = supportPreview['content-security-policy'];
  assert.ok(typeof supportPolicy === 'string');
  assert.match(supportPolicy, /frame-ancestors 'none'/u);
});
