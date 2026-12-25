// What one client may cost the server over a real WebSocket: commands waiting
// behind a slow handler, frames per window and unread output. A client over a
// limit loses its socket and nothing else: it can connect again at once.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import test, { type TestContext } from 'node:test';
import fastifyWebsocket from '@fastify/websocket';
import fastify from 'fastify';
import { registerCallWebSocket } from '../../../src/app/call-ws.routes.ts';
import type { RoomSurface } from '../../../src/domains/rooms/room-surface.policy.ts';
import { buildServerEnvelope } from '../../../src/realtime/envelope.ts';
import { createConnectionRegistry, type WsConnection } from '../../../src/realtime/registry.ts';
import { createWsHandler, type WsRoomRuntime } from '../../../src/realtime/ws-handler.ts';
import { fake } from '../../fakes/index.ts';
import { openWs, sendRawWs, sendWs, waitForClose, waitForWsType } from '../../ws-harness.ts';

const PATHS: Partial<Record<RoomSurface, string>> = { main: '/api/ws', widget: '/api/widget/ws' };
const SEAT = { roomId: 'room1', peerId: 'peer-alice', sessionToken: 'a'.repeat(32) };
const silent = { info() {}, warn() {}, error() {} };

async function startSurface(
  t: TestContext,
  surface: RoomSurface,
  runtime: Partial<WsRoomRuntime> = {},
  now: () => number = Date.now
) {
  const closed: WsConnection[] = [];
  const registry = createConnectionRegistry({
    maxConnectionsPerUser: 8,
    maxGuestConnectionsPerIp: 1,
    keepaliveMs: 15_000,
    onConnectionClose: (connection) => closed.push(connection),
    logger: silent
  });
  const app = fastify();
  app.register(fastifyWebsocket);
  const handler = createWsHandler({
    registry,
    surface,
    roomRuntime: fake<WsRoomRuntime>(runtime),
    now,
    logger: silent
  });
  registerCallWebSocket(app, surface, handler);
  await app.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => app.close());
  const address = app.server.address();
  assert.ok(address && typeof address === 'object');
  const { port } = address;
  async function open() {
    const session = openWs(port, { path: PATHS[surface] ?? '' });
    t.after(() => session.ws.terminate());
    await session.ready;
    return session;
  }
  const sockets = () => new Promise<number>((resolve) => app.server.getConnections((_error, count) => resolve(count)));
  return { registry, closed, open, sockets };
}

for (const surface of ['main', 'widget'] as const) {
  test(`${surface}: commands queued without end close the socket and are not run`, async (t) => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => (release = resolve));
    let updates = 0;
    const { closed, open } = await startSurface(t, surface, {
      async updatePeerState() {
        updates += 1;
        await blocked;
        return { ok: true };
      }
    });
    const flooder = await open();
    const closeCode = waitForClose(flooder.ws);
    for (let i = 0; i < 290; i += 1) sendWs(flooder.ws, 'room.peer.update', { ...SEAT, patch: { muted: true } });
    // Not 1008: the widget takes that code for the end of the call.
    assert.equal(await closeCode, 1013);
    release();
    await closed[0]?.inboundMessageQueue;
    assert.ok(updates <= 1, `${updates} commands ran`);

    // One guest socket is allowed per address here, so the place was freed.
    const again = await open();
    sendWs(again.ws, 'ping', { at: 1 });
    await waitForWsType(again.frames, 'pong');
  });

  test(`${surface}: a flood of frames closes the socket, valid or not`, async (t) => {
    const { open } = await startSurface(t, surface);
    for (const frame of [{ type: 'ping', payload: { at: 1 } }, 'not a command']) {
      const flooder = await open();
      const closeCode = waitForClose(flooder.ws);
      for (let i = 0; i < 2000; i += 1) sendRawWs(flooder.ws, frame);
      assert.equal(await closeCode, 1013);
      assert.ok(flooder.frames.length <= 301, `${flooder.frames.length} answers`);
    }
    const again = await open();
    sendWs(again.ws, 'ping', { at: 1 });
    await waitForWsType(again.frames, 'pong');
  });

  test(`${surface}: a client that never reads is cut off`, async (t) => {
    const { registry, closed, open } = await startSurface(t, surface);
    const deaf = await open();
    deaf.ws.pause();
    const [connection] = registry.allConnections();
    assert.ok(connection);
    const frame = buildServerEnvelope('pong', { at: 1 }, 'x'.repeat(256 * 1024));
    let sent = 0;
    while (closed.length === 0 && sent < 400) {
      // Never a failed send: that would end a voice seat without its reconnect lease.
      assert.equal(registry.sendToConnection(connection, frame), true);
      sent += 1;
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.deepEqual(closed, [connection]);

    const again = await open();
    sendWs(again.ws, 'ping', { at: 1 });
    await waitForWsType(again.frames, 'pong');
  });
}

test('a reconnect burst while the database is slow is served in full', async (t) => {
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => (release = resolve));
  let updates = 0;
  const { open } = await startSurface(t, 'main', {
    async updatePeerState() {
      await blocked;
      updates += 1;
      return { ok: true };
    }
  });
  const session = await open();
  for (let i = 0; i < 150; i += 1) sendWs(session.ws, 'room.peer.update', { ...SEAT, patch: { muted: i % 2 === 0 } });
  sendWs(session.ws, 'ping', { at: 1 });
  await waitForWsType(session.frames, 'pong');
  release();
  while (updates < 150 && session.ws.readyState === 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(updates, 150);
  assert.equal(session.ws.readyState, 1);
});

test('a client that keeps reading gets more than the backlog limit in total', async (t) => {
  const { registry, open } = await startSurface(t, 'main');
  const session = await open();
  const [connection] = registry.allConnections();
  assert.ok(connection);
  const text = 'x'.repeat(1024 * 1024);
  for (let i = 0; i < 12; i += 1) {
    const received: Promise<unknown[]> = once(session.ws, 'message');
    registry.sendToConnection(connection, buildServerEnvelope('pong', { at: i }, text));
    await received;
  }
  assert.equal(session.ws.readyState, 1);
});

test('a long call is not cut by the commands and frames it has already been served', async (t) => {
  let clock = 1_000_000;
  let updates = 0;
  const runtime = {
    async updatePeerState() {
      updates += 1;
      return { ok: true } as const;
    }
  };
  const { open } = await startSurface(t, 'main', runtime, () => clock);
  const session = await open();
  // More than either limit in all, never close to one at a time.
  for (let round = 1; round <= 4; round += 1) {
    for (let i = 0; i < 100; i += 1) sendWs(session.ws, 'room.peer.update', { ...SEAT, patch: { muted: i % 2 === 0 } });
    while (updates < round * 100 && session.ws.readyState === 1) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(session.ws.readyState, 1, `round ${round}`);
    clock += 10_001;
  }
  assert.equal(updates, 400);
});

test('a flooding client that never reads does not keep its socket after the close', async (t) => {
  const { closed, open, sockets } = await startSurface(t, 'main');
  const deaf = await open();
  deaf.ws.pause();
  for (let i = 0; i < 1000; i += 1) sendWs(deaf.ws, 'ping', { at: i });
  while (closed.length === 0) await new Promise((resolve) => setTimeout(resolve, 10));
  const deadline = Date.now() + 5_000;
  while ((await sockets()) > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(await sockets(), 0);
});
