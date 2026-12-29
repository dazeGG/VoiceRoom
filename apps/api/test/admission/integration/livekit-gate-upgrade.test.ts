// The gate checks one request per upgrade, so nothing a client sends may reach
// LiveKit until LiveKit itself has switched protocols. These tests drive the
// gate over real sockets against a scripted upstream.

import assert from 'node:assert/strict';
import net from 'node:net';
import test, { type TestContext } from 'node:test';

import type {
  CredentialBoundaryService,
  GateRoomStore
} from '../../../src/domains/admission/credential-boundary.service.ts';
import { createLiveKitAuthGateService } from '../../../src/domains/admission/livekit-auth-gate.service.ts';
import { fake } from '../../fakes/index.ts';

const SWITCHING = 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n';
const HOST = '127.0.0.1';

async function listen(t: TestContext, server: net.Server, sockets = new Set<net.Socket>()): Promise<number> {
  server.on('connection', (socket: net.Socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => sockets.delete(socket));
  });
  t.after(() => {
    server.close();
    for (const socket of sockets) socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, HOST, resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return address.port;
}

// `answer` runs once, when the first complete request head has arrived.
async function setup(t: TestContext, answer: (socket: net.Socket) => void) {
  const upstream = { received: '', connections: 0, closed: 0 };
  const upstreamPort = await listen(
    t,
    net.createServer((socket) => {
      upstream.connections += 1;
      let answered = false;
      socket.on('close', () => (upstream.closed += 1));
      socket.on('data', (chunk) => {
        upstream.received += chunk.toString('latin1');
        if (answered || !upstream.received.includes('\r\n\r\n')) return;
        answered = true;
        answer(socket);
      });
    })
  );
  const now = Date.now();
  const gate = createLiveKitAuthGateService({
    boundary: fake<CredentialBoundaryService>({
      authorizeCredential: async () => ({
        ok: true as const,
        claims: {
          cid: 'cid-1',
          exp: now + 60_000,
          iat: now,
          peer: 'peer-1',
          pEpoch: 1,
          pId: 'guest-1',
          pType: 'guest',
          room: 'room-1'
        }
      }),
      assertReady: async () => true as const
    }),
    roomStore: fake<GateRoomStore>(),
    logger: { error: () => {}, warn: () => {} },
    upstreamUrl: `ws://${HOST}:${upstreamPort}`,
    upgradeTimeoutMs: 300
  });
  const gateSockets = new Set<net.Socket>();
  const gatePort = await listen(t, gate.createServer(), gateSockets);
  return { upstream, gatePort, gateSockets };
}

function upgrade(path = '/rtc'): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const payload = { sub: 'peer-1', nbf: Math.floor(Date.now() / 1000), video: { room: 'voice-room-room-1' } };
  const token = `${encode({ alg: 'HS256' })}.${encode(payload)}.signature`;
  return (
    `GET ${path}?access_token=${token}&vr_gate_credential=credential HTTP/1.1\r\n` +
    'Host: livekit.example\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'
  );
}

function connect(t: TestContext, port: number) {
  const socket = net.connect(port, HOST);
  const client = { socket, received: '', closed: false };
  t.after(() => socket.destroy());
  socket.on('error', () => {});
  socket.on('data', (chunk) => (client.received += chunk.toString('latin1')));
  socket.on('close', () => (client.closed = true));
  return client;
}

async function until(condition: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!condition()) {
    if (Date.now() > deadline) assert.fail(message);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('a refused upgrade is passed on once and a later request never reaches LiveKit', async (t) => {
  const { upstream, gatePort } = await setup(t, (socket) =>
    socket.write(
      'HTTP/1.1 401 Unauthorized\r\nConnection: keep-alive\r\nKeep-Alive: timeout=60\r\nX-Reason: jwt\r\nContent-Length: 6\r\n\r\ndenied'
    )
  );
  const client = connect(t, gatePort);
  client.socket.write(upgrade());
  await until(() => client.received.endsWith('denied'), 'the refusal must reach the client');
  client.socket.write('GET /rtc?access_token=revoked HTTP/1.1\r\nHost: livekit.example\r\n\r\n');
  await until(() => client.closed && upstream.closed === 1, 'both sides must close');

  assert.match(client.received, /^HTTP\/1\.1 401 Unauthorized\r\n/);
  assert.match(client.received, /\r\nX-Reason: jwt\r\n/);
  assert.match(client.received, /\r\nConnection: close\r\n/);
  assert.doesNotMatch(client.received, /keep-alive/i);
  assert.equal(upstream.received.includes('revoked'), false);
  assert.equal(upstream.connections, 1);
});

test('a request sent along with a refused upgrade never reaches LiveKit', async (t) => {
  const { upstream, gatePort } = await setup(t, (socket) =>
    setTimeout(
      () => socket.write('HTTP/1.1 401 Unauthorized\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nno\r\n0\r\n\r\n'),
      50
    )
  );
  const client = connect(t, gatePort);
  client.socket.write(`${upgrade()}GET /rtc?access_token=revoked HTTP/1.1\r\nHost: x\r\n\r\n`);
  await until(() => client.closed && upstream.closed === 1, 'both sides must close');
  assert.match(client.received, /^HTTP\/1\.1 401 [^]*\r\n\r\n2\r\nno\r\n0\r\n\r\n$/);
  assert.equal(upstream.received.includes('revoked'), false);
});

test('a refusal whose head and body arrive in pieces is passed on whole', async (t) => {
  const { gatePort } = await setup(t, (socket) => {
    void (async () => {
      for (const part of ['HTTP/1.1 40', '3 Forbidden\r\nContent-Length: 4\r', '\n\r', '\nno', 'pe']) {
        socket.write(part);
        await pause(10);
      }
    })();
  });
  const client = connect(t, gatePort);
  client.socket.write(upgrade());
  await until(() => client.closed, 'the client must be closed');
  assert.equal(client.received, 'HTTP/1.1 403 Forbidden\r\nContent-Length: 4\r\nConnection: close\r\n\r\nnope');
});

test('a split 101 opens the tunnel, and frames next to it and early client bytes keep their order', async (t) => {
  let beforeSwitch = '';
  const { upstream, gatePort } = await setup(t, (socket) => {
    socket.write(SWITCHING.slice(0, -2));
    setTimeout(() => {
      beforeSwitch = upstream.received;
      socket.write(`${SWITCHING.slice(-2)}server-frame`);
    }, 50);
  });
  const client = connect(t, gatePort);
  client.socket.write(`${upgrade()}early-1 `);
  await until(() => upstream.received !== '', 'the upgrade must be forwarded');
  client.socket.write('early-2 ');
  await until(() => client.received === `${SWITCHING}server-frame`, 'the 101 and its frame must reach the client');
  client.socket.write('late');
  await until(() => upstream.received.endsWith('early-1 early-2 late'), 'client bytes must arrive in order');
  assert.equal(beforeSwitch.includes('early'), false, 'nothing may be forwarded before the 101');
  await pause(400);
  assert.equal(client.closed, false, 'the response deadline must not cut an open tunnel');
  client.socket.destroy();
  await until(() => upstream.closed === 1, 'the upstream must close with the client');
});

test('an open tunnel closes when LiveKit closes it', async (t) => {
  const { gatePort } = await setup(t, (socket) => socket.end(`${SWITCHING}bye`));
  const client = connect(t, gatePort);
  client.socket.write(upgrade());
  await until(() => client.closed, 'the client must be closed');
  assert.equal(client.received, `${SWITCHING}bye`);
});

const invalidAnswers: [string, string][] = [
  ['an oversized head', `HTTP/1.1 101 Switching Protocols\r\nX-Pad: ${'a'.repeat(40_000)}`],
  ['a head that is not HTTP', 'nonsense\r\n\r\n'],
  ['an interim answer', 'HTTP/1.1 100 Continue\r\n\r\n'],
  ['a switch to another protocol', 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: h2c\r\n\r\n']
];
for (const [name, answer] of invalidAnswers) {
  test(`${name} from the upstream closes both sides with 502`, async (t) => {
    const { upstream, gatePort } = await setup(t, (socket) => socket.write(answer));
    const client = connect(t, gatePort);
    client.socket.write(upgrade());
    await until(() => client.closed && upstream.closed === 1, 'both sides must close');
    assert.match(client.received, /^HTTP\/1\.1 502 /);
  });
}

test('an upstream that closes without an answer gives 502', async (t) => {
  const { gatePort } = await setup(t, (socket) => socket.end());
  const client = connect(t, gatePort);
  client.socket.write(upgrade());
  await until(() => client.closed, 'the client must be closed');
  assert.match(client.received, /^HTTP\/1\.1 502 /);
});

test('a silent upstream is cut at the deadline with 504', async (t) => {
  const { upstream, gatePort } = await setup(t, () => {});
  const client = connect(t, gatePort);
  client.socket.write(upgrade());
  await until(() => client.closed && upstream.closed === 1, 'both sides must close');
  assert.match(client.received, /^HTTP\/1\.1 504 /);
});

test('a refusal body that never ends is cut at the deadline', async (t) => {
  const { upstream, gatePort } = await setup(t, (socket) => socket.write('HTTP/1.1 401 Unauthorized\r\n\r\npartial'));
  const client = connect(t, gatePort);
  client.socket.write(upgrade());
  await until(() => client.closed && upstream.closed === 1, 'both sides must close');
  assert.match(client.received, /^HTTP\/1\.1 401 [^]*partial$/);
});

test('too many client bytes before the 101 close both sides', async (t) => {
  const { upstream, gatePort } = await setup(t, () => {});
  const client = connect(t, gatePort);
  client.socket.write(upgrade());
  await until(() => upstream.received !== '', 'the upgrade must be forwarded');
  client.socket.write('x'.repeat(40_000));
  await until(() => client.closed && upstream.closed === 1, 'both sides must close');
  assert.match(client.received, /^HTTP\/1\.1 400 /);
  assert.equal(upstream.received.includes('xxx'), false);
});

test('a client that leaves before the 101 closes the upstream at once', async (t) => {
  const { upstream, gatePort } = await setup(t, () => {});
  const client = connect(t, gatePort);
  client.socket.write(upgrade());
  await until(() => upstream.received !== '', 'the upgrade must be forwarded');
  const left = Date.now();
  client.socket.end();
  await until(() => upstream.closed === 1, 'the upstream must close');
  assert.ok(Date.now() - left < 200, 'the upstream must not wait for the deadline');
});

test('only paths that stay under the signal path after normalisation are forwarded', async (t) => {
  const { upstream, gatePort } = await setup(t, (socket) => socket.write(SWITCHING));
  for (const path of [
    '/rtc/../x',
    '/rtc/%2e%2e/x',
    '/rtc/..%2fx',
    '/rtc/..%5cx',
    '/rtc\\..\\x',
    '/rtcx',
    '/x/../rtc',
    '//rtc'
  ]) {
    const client = connect(t, gatePort);
    client.socket.write(upgrade(path));
    await until(() => client.closed, `${path} must be closed`);
    assert.match(client.received, /^HTTP\/1\.1 404 /, path);
  }
  assert.equal(upstream.connections, 0);
  for (const path of ['/rtc', '/rtc/', '/rtc/v1', '/rtc/v1/../v1']) {
    const client = connect(t, gatePort);
    client.socket.write(upgrade(path));
    await until(() => client.received === SWITCHING, `${path} must be forwarded`);
  }
  assert.match(upstream.received, /GET \/rtc\/v1\?/);
  assert.equal(upstream.received.includes('..'), false);
});

test('a request target that is not a URL gets 404 and the gate keeps serving', async (t) => {
  const { gatePort } = await setup(t, () => {});
  for (let i = 0; i < 2; i += 1) {
    const client = connect(t, gatePort);
    client.socket.write('GET // HTTP/1.1\r\nHost: livekit.example\r\nConnection: close\r\n\r\n');
    await until(() => client.closed, 'the client must be closed');
    assert.match(client.received, /^HTTP\/1\.1 404 /);
  }
});

test('a request sent while a refusal body is still arriving never reaches LiveKit', async (t) => {
  const { upstream, gatePort } = await setup(t, (socket) => socket.write('HTTP/1.1 401 Unauthorized\r\n\r\npartial'));
  const client = connect(t, gatePort);
  client.socket.write(upgrade());
  await until(() => client.received.endsWith('partial'), 'the start of the refusal must reach the client');
  client.socket.write('GET /rtc?access_token=revoked HTTP/1.1\r\nHost: livekit.example\r\n\r\n');
  await until(() => client.closed && upstream.closed === 1, 'both sides must close');
  assert.equal(upstream.received.includes('revoked'), false);
});

test('an endless refusal body is cut at its limit without waiting for the deadline', async (t) => {
  const { upstream, gatePort } = await setup(t, (socket) =>
    socket.write(`HTTP/1.1 401 Unauthorized\r\n\r\n${'z'.repeat(200_000)}`)
  );
  const client = connect(t, gatePort);
  client.socket.write(upgrade());
  await until(() => client.closed && upstream.closed === 1, 'both sides must close');
  assert.equal(client.received.split('\r\n\r\n')[1]?.length, 64 * 1024);
});

test('a refused client that keeps its side open and its body unread is let go', async (t) => {
  const { gatePort, gateSockets } = await setup(t, () => {});
  for (const path of ['/x', '/rtc']) {
    // Half-open: this client never closes by itself.
    const socket = net.connect({ port: gatePort, host: HOST, allowHalfOpen: true });
    t.after(() => socket.destroy());
    socket.on('error', () => {});
    socket.write(
      `GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nContent-Length: 40000\r\n\r\n${'x'.repeat(40_000)}`
    );
  }
  await until(() => gateSockets.size === 2, 'both must connect');
  await until(() => gateSockets.size === 0, 'the gate must not keep refused sockets');
});

test('the validate probe goes upstream without the length of a body it does not carry', async (t) => {
  const { upstream, gatePort } = await setup(t, (socket) =>
    socket.write('HTTP/1.1 200 OK\r\nContent-Length: 7\r\n\r\nsuccess')
  );
  const client = connect(t, gatePort);
  client.socket.write(
    upgrade('/rtc/validate').replace(
      'Connection: Upgrade\r\nUpgrade: websocket\r\n',
      'Connection: close\r\nContent-Length: 40\r\n'
    )
  );
  await until(() => client.received.includes('success'), 'the answer must reach the client');
  assert.match(upstream.received, /^GET \/rtc\/validate\?/);
  assert.doesNotMatch(upstream.received, /content-length|transfer-encoding|gate_credential/i);
});
