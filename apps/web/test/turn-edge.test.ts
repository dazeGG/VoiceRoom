import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (relative: string) => readFileSync(join(repoRoot, relative), 'utf8');

test('TURN/TLS shares :443 through Caddy layer4 and stays off unless enabled', () => {
  const caddyfile = read('Caddyfile');
  const options = read('config/caddy/turn.options');
  const site = read('config/caddy/turn.site');
  const entrypoint = read('config/caddy/entrypoint.sh');

  // Nothing TURN-related is active until the entrypoint copies the snippets.
  assert.match(caddyfile, /^\{\s*#[^\n]*\n[\s\S]*?import \/etc\/caddy\/turn\.d\/\*\.options\s*\}/);
  assert.match(caddyfile, /\nimport \/etc\/caddy\/turn\.d\/\*\.site\n/);
  assert.match(entrypoint, /if \[ "\$\{TURN_ENABLED:-false\}" = "true" \]/);
  assert.match(entrypoint, /TURN_ENABLED=true requires TURN_DOMAIN/);
  assert.match(entrypoint, /exec caddy run --config \/etc\/caddy\/Caddyfile --adapter caddyfile/);
  assert.doesNotMatch(entrypoint, /\r/, 'the entrypoint runs under /bin/sh and must keep LF line endings');

  // SNI for TURN_DOMAIN is terminated and proxied to LiveKit; the rest falls
  // through to the regular TLS wrapper and HTTP sites.
  assert.match(
    options,
    /layer4 \{\s*@turn tls sni \{\$TURN_DOMAIN\}\s*route @turn \{\s*tls\s*proxy livekit:5349\s*\}\s*\}\s*tls/
  );
  assert.match(site, /\{\$TURN_DOMAIN\} \{\s*respond 404\s*\}/);
});

test('the web image carries caddy-l4 and the TURN snippets', () => {
  const dockerfile = read('Dockerfile');
  assert.match(dockerfile, /^ARG CADDY_BUILD_IMAGE=caddy:2\.11\.4-builder-alpine$/m);
  assert.match(dockerfile, /^FROM \$\{CADDY_BUILD_IMAGE\} AS caddy-build$/m);
  assert.match(dockerfile, /xcaddy build v2\.11\.4 --with github\.com\/mholt\/caddy-l4@v0\.1\.2/);
  assert.match(dockerfile, /COPY --from=caddy-build \/usr\/bin\/caddy \/usr\/bin\/caddy/);
  assert.match(
    dockerfile,
    /COPY config\/caddy\/turn\.options config\/caddy\/turn\.site \/etc\/caddy\/turn-available\//
  );
  assert.match(dockerfile, /CMD \["voiceroom-caddy"\]/);
});

test('the personal web image uses the same SNI routing and managed TURN site as the main image', () => {
  const dockerfile = read('Dockerfile');
  const caddyfile = read('config/personal/Caddyfile');

  assert.match(dockerfile, /FROM caddy-runtime AS web/);
  assert.match(dockerfile, /FROM caddy-runtime AS personal-web/);
  assert.match(caddyfile, /^\{[\s\S]*?import \/etc\/caddy\/turn\.d\/\*\.options\s*\}/);
  assert.match(caddyfile, /\nimport \/etc\/caddy\/turn\.d\/\*\.site\n/);
});

test('LiveKit runs embedded TURN behind external TLS with published UDP and relay ports', () => {
  const compose = read('docker-compose.yml');
  assert.match(
    compose,
    /turn:\n\s+enabled: \$\{TURN_ENABLED:-false\}\n\s+domain: "\$\{TURN_DOMAIN:-\}"\n\s+tls_port: 5349\n\s+udp_port: \$\{LIVEKIT_TURN_UDP_PORT:-3478\}\n\s+external_tls: true/
  );
  // Resolved default and alternate ports are exercised by
  // scripts/test/behind-edge-compose.test.mts through Docker Compose itself.
  assert.match(compose, /max_participants: \$\{LIVEKIT_MAX_PARTICIPANTS:-24\}/);
  assert.match(compose, /TURN_ENABLED: \$\{TURN_ENABLED:-false\}\n\s+TURN_DOMAIN: \$\{TURN_DOMAIN:-\}/);
});

test('the personal stack defaults to TURN with the same hostname in Caddy and LiveKit', () => {
  const compose = read('docker-compose.personal.yml');
  assert.match(
    compose,
    /turn:\n\s+enabled: \$\{PERSONAL_TURN_ENABLED:-true\}\n\s+domain: "turn\.\$\{PERSONAL_DOMAIN\}"\n\s+tls_port: 5349\n\s+udp_port: \$\{PERSONAL_TURN_UDP_PORT:-3478\}\n\s+external_tls: true\n\s+relay_range_start: \$\{PERSONAL_RELAY_PORT_FIRST:-30000\}\n\s+relay_range_end: \$\{PERSONAL_RELAY_PORT_LAST:-30099\}/
  );
  assert.match(compose, /TURN_ENABLED: \$\{PERSONAL_TURN_ENABLED:-true\}\n\s+TURN_DOMAIN: turn\.\$\{PERSONAL_DOMAIN\}/);
  assert.ok(
    compose.includes('${PERSONAL_TURN_UDP_PORT:-3478}:${PERSONAL_TURN_UDP_PORT:-3478}/udp'),
    'TURN/UDP uses the same internal and published port'
  );
  const relayRange = '${PERSONAL_RELAY_PORT_FIRST:-30000}-${PERSONAL_RELAY_PORT_LAST:-30099}';
  assert.ok(compose.includes(`${relayRange}:${relayRange}/udp`), 'all relay ports are published');
});
