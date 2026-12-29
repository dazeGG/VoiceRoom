// The LiveKit auth gate sits on raw sockets, and a socket can go away at any
// moment: before the gate answers, while authorization is still pending, or
// between the upstream connecting and the tunnel being written. Each of those
// must end in a closed socket rather than a write into a dead one or a crash
// of the whole gate process. These cases are the gate's strict branch budget.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import test, { mock } from 'node:test';
import { nativeVoiceIdentity } from '@voiceroom/shared/validation';

import type {
  CredentialBoundaryService,
  GateRoomStore
} from '../../../src/domains/admission/credential-boundary.service.ts';
import type { GateClaims } from '../../../src/domains/admission/gate-credential-signer.ts';
import { createLiveKitAuthGateService } from '../../../src/domains/admission/livekit-auth-gate.service.ts';
import { NATIVE_VOICE_LEASE_ATTRIBUTE } from '../../../src/domains/admission/livekit-token-binding.mts';
import { createPrivateCallOwnerRepository } from '../../../src/domains/admission/private-call-owner.repository.ts';
import { seedVoiceCall } from '../../fixtures/voice-call.ts';
import { createNativeVoiceMediaRepository } from '../../../src/domains/admission/native-voice-media.repository.ts';
import { createNativeVoiceRepository } from '../../../src/domains/admission/native-voice.repository.ts';
import { createVoiceOwnerRepository } from '../../../src/domains/admission/native-voice-owner.repository.ts';
import { createLiveKitCredentialProvider } from '../../../src/domains/admission/livekit-credential-provider.ts';
import { createCredentialBoundaryService } from '../../../src/domains/admission/credential-boundary.service.ts';
import { createGateCredentialRepository } from '../../../src/domains/admission/gate-credential.repository.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { fake } from '../../fakes/index.ts';

class FakeSocket extends EventEmitter {
  destroyed = false;
  writable: boolean;
  writableEnded = false;
  writes: string[] = [];
  throwOnWrite: boolean;
  end?: (data?: string | Buffer) => void;

  constructor({ writable = true, withEnd = true, throwOnWrite = false } = {}) {
    super();
    this.writable = writable;
    this.throwOnWrite = throwOnWrite;
    if (withEnd) {
      this.end = (data?: string | Buffer) => {
        if (this.throwOnWrite) throw new Error('end failed');
        if (data !== undefined) this.writes.push(data.toString());
        this.writableEnded = true;
      };
    }
  }

  write(data: string | Buffer) {
    if (this.throwOnWrite) throw new Error('write failed');
    this.writes.push(data.toString());
    return true;
  }

  destroy() {
    this.destroyed = true;
  }

  pipe<T>(destination: T): T {
    return destination;
  }
}

// A credential and a LiveKit JWT that belong to the same admission, so the
// token-binding check passes and the socket branches below are what is tested.
const CLAIMS = {
  cid: 'cid-1',
  exp: Date.now() + 60_000,
  iat: Date.now(),
  peer: 'peer-1',
  pEpoch: 1,
  pId: 'guest-1',
  pType: 'guest',
  room: 'room-1'
} satisfies GateClaims;
function accessToken(room = 'voice-room-room-1') {
  return [
    Buffer.from('{"alg":"HS256"}').toString('base64url'),
    Buffer.from(JSON.stringify({ sub: 'peer-1', nbf: Math.floor(Date.now() / 1000), video: { room } })).toString(
      'base64url'
    ),
    'signature'
  ].join('.');
}

type GateError = { evt?: string; msg?: string | undefined };

type GateOptions = NonNullable<Parameters<typeof createLiveKitAuthGateService>[0]>;

function createGate({ errors = new Array<GateError>(), ...options }: GateOptions & { errors?: GateError[] } = {}) {
  const boundary = fake<CredentialBoundaryService>({
    authorizeCredential: async () => ({ ok: true as const, claims: CLAIMS }),
    assertReady: async () => true as const
  });
  const service = createLiveKitAuthGateService({
    boundary,
    roomStore: fake<GateRoomStore>(),
    logger: {
      error: (fields: GateError, msg?: string) => errors.push({ ...fields, msg }),
      warn: () => {}
    },
    upstreamUrl: 'ws://127.0.0.1:7880',
    ...options
  });
  return service.createServer();
}

const flush = () => new Promise((resolve) => setImmediate(resolve));
const upgradeRequest = (url = `/rtc?access_token=${accessToken()}&vr_gate_credential=credential`) => ({
  url,
  headers: {}
});

test(
  'owner and mixed child each forward once on the assigned room revision, and child permission expires with the parent',
  { skip: !process.env.TEST_DATABASE_URL, timeout: 45_000 },
  async (t) => {
    const { createTestDatabase } = await import('../../db-harness.ts');
    const database = await createTestDatabase(t);
    const db = kyselyOn(database.pool);
    const roomId = 'owner-room',
      peerId = 'peer-123',
      accountId = 'account-1';
    const media = { region: 'spb' as const, revision: 3 };
    await db
      .insertInto('rooms')
      .values({ id: roomId, media_region: media.region, media_revision: media.revision })
      .execute();
    const owners = createVoiceOwnerRepository(db);
    const owner = await owners.begin(
      {
        version: 2,
        roomId,
        peerId,
        generation: 'a'.repeat(32),
        sessionToken: 's'.repeat(32),
        operationId: randomUUID(),
        previousLeaseId: null,
        target: 'native'
      },
      accountId,
      2
    );
    assert.ok(owner);
    const secret = 'test-gate-secret-'.repeat(3);
    const boundary = createCredentialBoundaryService({ secret, roomStore: createGateCredentialRepository({ db }) });
    const provider = createLiveKitCredentialProvider({
      boundary,
      resolveTarget: async () => ({
        ...media,
        enabled: true,
        apiKey: 'key',
        apiSecret: 'secret',
        roomName: 'voice-room-owner-room~3',
        url: 'ws://sfu',
        adminUrl: 'http://sfu',
        gateUrl: 'wss://gate',
        gateSecret: secret
      })
    });
    const bootstrap = await provider.ownerBootstrap({
      roomId,
      peerId,
      accountId,
      leaseId: owner.id,
      issuedAt: owner.issued_at,
      expiresAt: owner.bootstrap_expires_at,
      media,
      epoch: owner.principal_epoch
    });
    assert.ok(await owners.prepare(owner, bootstrap.gateCredentialHash, true));
    const parentCredential = await db
      .selectFrom('livekit_gate_credentials')
      .select('metadata')
      .where('id', '=', owner.id)
      .executeTakeFirstOrThrow();
    assert.deepEqual(parentCredential.metadata, { mixedCompatible: true });
    const validUntil = new Date(Date.now() + 60_000);
    assert.ok(await createNativeVoiceRepository(db).renew(owner.id, validUntil, validUntil));
    const query = new URL(bootstrap.url).searchParams;
    query.set('access_token', bootstrap.token);
    const request = upgradeRequest('/rtc?' + query.toString());
    const gate = createLiveKitAuthGateService({
      pool: database.pool,
      boundary,
      apiKey: 'key',
      apiSecret: 'secret',
      upstreamUrl: 'ws://127.0.0.1:7880',
      superviseWidgets: false
    });
    t.after(async () => {
      await gate.stop();
      await database.cleanup();
    });
    const server = gate.createServer();
    for (let i = 0; i < 2; i++) assert.ok((await gate.authorize('/rtc/validate?' + query.toString(), {})).ok);
    assert.equal((await owners.byId(owner.id))?.forwarded_at, null);
    await assertSingleForward(server, request);
    assert.ok((await owners.byId(owner.id))?.forwarded_at);
    assert.ok(await owners.claimGrant(owner, 'PA_parent'));
    assert.ok(await owners.finishGrant(owner, 'PA_parent'));
    const children = createNativeVoiceMediaRepository(db);
    const child = await children.begin(
      {
        roomId,
        peerId,
        generation: owner.generation,
        sessionToken: 's'.repeat(32),
        leaseId: owner.id,
        operationId: randomUUID(),
        sources: ['camera']
      },
      accountId
    );
    assert.ok(child);
    const childAdmission = await provider.mixedBootstrap({
      roomId,
      peerId,
      accountId,
      leaseId: child.id,
      ownerId: owner.id,
      issuedAt: child.issued_at,
      expiresAt: child.bootstrap_expires_at,
      media,
      epoch: owner.principal_epoch,
      sources: ['camera']
    });
    assert.ok(await children.prepare(child, childAdmission.gateCredentialHash));
    const childQuery = new URL(childAdmission.url).searchParams;
    childQuery.set('access_token', childAdmission.token);
    const childUrl = '/rtc?' + childQuery.toString();
    const childDecision = await gate.authorize(childUrl, {});
    assert.ok(childDecision.ok);
    assert.ok((await gate.authorize(childUrl, {})).ok);
    await assertSingleForward(server, upgradeRequest(childUrl));
    assert.equal((await gate.authorize(childUrl, {})).ok, false);
    assert.ok(await children.window(childDecision.claims, media));
    assert.equal(await children.window(childDecision.claims, { ...media, revision: 0 }), null);
    await owners.retireOwner(owner);
    assert.equal(await children.window(childDecision.claims, media), null);
  }
);

async function assertSingleForward(server: http.Server, request: ReturnType<typeof upgradeRequest>) {
  const dials: FakeSocket[] = [];
  const bothDialed = Promise.withResolvers<void>();
  await withConnect(
    () => {
      const socket = new FakeSocket();
      dials.push(socket);
      if (dials.length === 2) bothDialed.resolve();
      return socket;
    },
    async () => {
      const clients = [new FakeSocket(), new FakeSocket()];
      for (const client of clients) server.emit('upgrade', request, client, Buffer.alloc(0));
      await bothDialed.promise;
      for (const socket of dials) socket.emit('connect');
      const deadline = Date.now() + 3500;
      while (
        (dials.filter((s) => s.writes.length > 0).length !== 1 || clients.filter((s) => s.destroyed).length !== 1) &&
        Date.now() < deadline
      )
        await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(dials.filter((s) => s.writes.length > 0).length, 1);
      assert.equal(clients.filter((s) => s.destroyed).length, 1);
    }
  );
}

test(
  'private call validates twice, consumes one concurrent forward and refuses reuse after upgrade',
  { skip: !process.env.TEST_DATABASE_URL, timeout: 15000 },
  async (t) => {
    const { createTestDatabase } = await import('../../db-harness.ts');
    const { pool, cleanup } = await createTestDatabase(t);
    t.after(cleanup);
    await pool.query(
      "INSERT INTO users (id,login,display_name,password_hash,calls_from) VALUES ('alice','alice','Alice','x','everyone'),('bob','bob','Bob','x','everyone')"
    );
    const { room, callId } = await seedVoiceCall(pool, 'alice', 'bob');
    const db = kyselyOn(pool);
    const owners = createPrivateCallOwnerRepository(db);
    const seat = {
      callId,
      roomId: room.id,
      peerId: 'c-' + 'a'.repeat(32),
      remotePeerId: 'c-' + 'b'.repeat(32),
      accountId: 'alice',
      sessionHash: 'd'.repeat(64),
      transportId: randomUUID(),
      seatProofHash: 'a'.repeat(64)
    };
    const row = await owners.begin(seat, randomUUID());
    assert.ok(row);
    const boundary = createCredentialBoundaryService({
      secret: 'private-call-test-'.repeat(3),
      roomStore: createGateCredentialRepository({ db })
    });
    const sfuPort = process.env.TEST_PRIVATE_CALL_LIVEKIT_PORT;
    const apiKey = sfuPort ? 'devkey' : 'key';
    const apiSecret = 'secret';
    const upstreamUrl = sfuPort ? 'ws://127.0.0.1:' + String(Number(sfuPort)) : 'ws://127.0.0.1:7880';
    const bootstrap = await createLiveKitCredentialProvider({
      boundary,
      apiKey,
      apiSecret,
      gateUrl: 'wss://gate'
    }).privateCallBootstrap({
      ...seat,
      leaseId: row.id,
      epoch: row.principal_epoch,
      issuedAt: row.issued_at,
      expiresAt: row.expires_at
    });
    assert.ok(await owners.prepare(row, bootstrap.gateCredentialHash));
    const query = new URL(bootstrap.url).searchParams;
    query.set('access_token', bootstrap.token);
    const gate = createLiveKitAuthGateService({
      pool,
      boundary,
      apiKey,
      apiSecret,
      upstreamUrl,
      superviseWidgets: false
    });
    t.after(() => gate.stop());
    for (let i = 0; i < 2; i++) assert.ok((await gate.authorize('/rtc/validate?' + query.toString(), {})).ok);
    assert.equal((await owners.owner(callId, seat.accountId))?.forwarded_at, null);
    const server = gate.createServer();
    if (sfuPort) {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      t.after(() => server.close());
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      const host = '127.0.0.1:' + String(addr.port);
      query.set('protocol', '15');
      for (let i = 0; i < 2; i++) {
        const response = await fetch('http://' + host + '/rtc/validate?' + query.toString());
        assert.equal(response.status, 200);
        await response.text();
      }
      const connect = () =>
        new Promise<boolean>((resolve) => {
          const socket = new WebSocket('ws://' + host + '/rtc?' + query.toString());
          socket.addEventListener(
            'message',
            () => {
              resolve(true);
              socket.close();
            },
            { once: true }
          );
          socket.addEventListener('error', () => resolve(false), { once: true });
          socket.addEventListener('close', () => resolve(false), { once: true });
        });
      const connected = await Promise.all([connect(), connect()]);
      assert.equal(connected.filter(Boolean).length, 1);
    } else {
      await assertSingleForward(server, upgradeRequest('/rtc?' + query.toString()));
    }
    assert.ok((await owners.owner(callId, seat.accountId))?.forwarded_at);
    assert.equal((await gate.authorize('/rtc/validate?' + query.toString(), {})).ok, false);
  }
);

test('a moved room uses the trusted upstream and rejects an older admission after switching back', async () => {
  let assignment: { region: 'spb' | 'moscow'; revision: number } = { region: 'moscow', revision: 1 };
  const server = createGate({
    secondaryUpstreamUrl: 'ws://moscow-media:7880',
    lookupRoomMedia: async () => assignment
  });
  const upstream = new FakeSocket();
  const current = new FakeSocket();
  const outdated = new FakeSocket();
  const connections: unknown[] = [];
  const request = upgradeRequest(
    `/rtc?access_token=${accessToken('voice-room-room-1~1')}&vr_gate_credential=credential`
  );

  await withConnect(
    (...args: unknown[]) => {
      connections.push(args[0]);
      return upstream;
    },
    async () => {
      server.emit('upgrade', request, current, Buffer.alloc(0));
      await flush();
      upstream.emit('connect');
      await flush();
      assert.equal(connections.length, 1);
      assert.deepEqual(connections[0], { noDelay: true, host: 'moscow-media', port: 7880 });
      assert.match(upstream.writes[0] ?? '', /host: moscow-media:7880/);

      assignment = { region: 'spb', revision: 2 };
      server.emit('upgrade', request, outdated, Buffer.alloc(0));
      await flush();
      assert.equal(connections.length, 1);
      assert.match(outdated.writes[0] ?? '', /^HTTP\/1\.1 403 Forbidden/);
    }
  );
});

test('a single-node main upgrade checks admission on both sides of the upstream dial', async () => {
  const steps: string[] = [];
  const server = createGate({
    boundary: {
      authorizeCredential: async () => {
        steps.push('authorized');
        return { ok: true, claims: CLAIMS };
      },
      assertReady: async () => true
    }
  });
  const upstream = new FakeSocket();
  await withConnect(
    () => {
      steps.push('dial');
      return upstream;
    },
    async () => {
      server.emit('upgrade', upgradeRequest(), new FakeSocket(), Buffer.alloc(0));
      await flush();
      assert.deepEqual(steps, ['authorized', 'dial']);
      assert.equal(upstream.writes.length, 0);
      upstream.emit('connect');
      await flush();
      assert.deepEqual(steps, ['authorized', 'dial', 'authorized']);
      assert.match(upstream.writes[0] ?? '', /^GET \/rtc/);
    }
  );
});

test('a change between gate approval and the upstream connection fences the delayed upgrade', async () => {
  let revision = 1;
  const server = createGate({
    secondaryUpstreamUrl: 'ws://moscow-media:7880',
    lookupRoomMedia: async () => ({ region: 'moscow', revision })
  });
  const upstream = new FakeSocket();
  const client = new FakeSocket();
  const request = upgradeRequest(
    `/rtc?access_token=${accessToken('voice-room-room-1~1')}&vr_gate_credential=credential`
  );

  await withConnect(
    () => upstream,
    async () => {
      server.emit('upgrade', request, client, Buffer.alloc(0));
      await flush();
      revision = 2;
      upstream.emit('connect');
      await flush();
    }
  );

  assert.equal(client.destroyed, true);
  assert.equal(upstream.destroyed, true);
  assert.deepEqual(upstream.writes, []);
});

test('the HTTP validate endpoint selects the same node and fences the same generations as upgrades', async (t) => {
  async function listen(server: http.Server): Promise<string> {
    t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    return `127.0.0.1:${address.port}`;
  }

  const primary = await listen(http.createServer((_request, reply) => reply.end('primary')));
  let upstreamHadCredential = true;
  const secondary = await listen(
    http.createServer((request, reply) => {
      const params = new URL(request.url ?? '/', 'http://localhost').searchParams;
      upstreamHadCredential = params.has('vr_gate_credential');
      reply.end('secondary');
    })
  );
  let assignment: { region: 'spb' | 'moscow'; revision: number } = { region: 'moscow', revision: 1 };
  const gate = await listen(
    createGate({
      upstreamUrl: `ws://${primary}`,
      secondaryUpstreamUrl: `ws://${secondary}`,
      lookupRoomMedia: async () => assignment
    })
  );
  const validate = (revision: number) =>
    fetch(
      `http://${gate}/rtc/v1/validate?access_token=${accessToken(`voice-room-room-1~${revision}`)}&vr_gate_credential=credential`
    );
  assert.equal(await (await validate(1)).text(), 'secondary');
  assert.equal(upstreamHadCredential, false);
  assignment = { region: 'spb', revision: 2 };
  assert.equal((await validate(1)).status, 403);
  assert.equal(await (await validate(2)).text(), 'primary');
});

test(
  'a Moscow companion uses the secondary upstream and its established tunnel closes when the room moves',
  { skip: !process.env.TEST_DATABASE_URL, timeout: 15_000 },
  async (t) => {
    const { createTestDatabase } = await import('../../db-harness.ts');
    const db = await createTestDatabase(t);
    const sql = kyselyOn(db.pool);
    await sql.insertInto('rooms').values({ id: CLAIMS.room, media_region: 'moscow', media_revision: 3 }).execute();
    const claims = {
      ...CLAIMS,
      cid: randomUUID(),
      companion: true,
      pType: 'account',
      pId: 'account-1',
      peer: 'native-peer',
      iat: Date.now(),
      exp: Date.now() + 60_000
    } satisfies GateClaims;
    const leases = createNativeVoiceRepository(sql);
    assert.ok(
      await leases.reserve(
        {
          id: claims.cid,
          room_id: claims.room,
          peer_id: claims.peer,
          account_id: claims.pId,
          generation: 'a'.repeat(32),
          expires_at: new Date(claims.exp)
        },
        2,
        2
      )
    );
    await leases.activate(claims.cid, new Date(Date.now() + 30_000));
    const proof = Buffer.from(
      JSON.stringify({
        sub: nativeVoiceIdentity(claims.peer, claims.cid),
        nbf: Math.floor(Date.now() / 1000),
        attributes: { [NATIVE_VOICE_LEASE_ATTRIBUTE]: claims.cid },
        video: {
          room: 'voice-room-room-1~3',
          canSubscribe: true,
          canPublish: false,
          canPublishData: false,
          roomJoin: true,
          hidden: true
        }
      })
    ).toString('base64url');
    t.mock.method(globalThis, 'fetch', async () => Response.json({ rooms: [] }));
    const service = createLiveKitAuthGateService({
      pool: db.pool,
      boundary: fake<CredentialBoundaryService>({ authorizeCredential: async () => ({ ok: true, claims }) }),
      apiKey: 'primary-key',
      apiSecret: 'primary-secret',
      upstreamUrl: 'ws://127.0.0.1:7880',
      secondaryUpstreamUrl: 'ws://moscow-media:7880',
      secondaryApiKey: 'secondary-key',
      secondaryApiSecret: 'secondary-secret',
      superviseWidgets: false
    });
    t.after(async () => {
      await service.stop();
      await db.cleanup();
    });
    await service.start();
    const upstream = new FakeSocket();
    const client = new FakeSocket();
    const opened = Promise.withResolvers<unknown>();
    await withConnect(
      (...args: unknown[]) => {
        opened.resolve(args[0]);
        return upstream;
      },
      async () => {
        const request = upgradeRequest(`/rtc?access_token=e30.${proof}.signature&vr_gate_credential=credential`);
        const authorized = await service.authorize(request.url, request.headers);
        assert.ok(authorized.ok, JSON.stringify(authorized));
        service.createServer().emit('upgrade', request, client, Buffer.alloc(0));
        assert.deepEqual(await opened.promise, { noDelay: true, host: 'moscow-media', port: 7880 });
        upstream.emit('connect');
        const deadline = Date.now() + 4_500;
        while (!upstream.writes.length && Date.now() < deadline)
          await new Promise((resolve) => setTimeout(resolve, 10));
        assert.match(upstream.writes[0] ?? '', /host: moscow-media:7880/);
        await sql
          .updateTable('rooms')
          .set({ media_region: 'spb', media_revision: 4 })
          .where('id', '=', CLAIMS.room)
          .execute();
        while (!client.destroyed && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 30));
        assert.equal(client.destroyed, true);
        assert.equal(upstream.destroyed, true);
      }
    );
  }
);

test(
  'a durable media-region change closes an already-established tunnel to the previous node',
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const { createTestDatabase } = await import('../../db-harness.ts');
    const db = await createTestDatabase(t);
    await db.pool.query("INSERT INTO rooms(id,kind,empty_since) VALUES('room-1','main',now())");
    const service = createLiveKitAuthGateService({
      pool: db.pool,
      boundary: fake<CredentialBoundaryService>({
        authorizeCredential: async () => ({ ok: true, claims: CLAIMS }),
        assertReady: async () => true
      }),
      upstreamUrl: 'ws://127.0.0.1:7880',
      secondaryUpstreamUrl: 'ws://moscow-media:7880',
      superviseWidgets: false
    });
    await service.start();
    t.after(async () => {
      await service.stop();
      await db.cleanup();
    });
    const server = service.createServer();
    const upstream = new FakeSocket();
    const client = new FakeSocket();
    const opened = Promise.withResolvers<void>();
    await withConnect(
      () => {
        opened.resolve();
        return upstream;
      },
      async () => {
        server.emit('upgrade', upgradeRequest(), client, Buffer.alloc(0));
        await opened.promise;
        upstream.emit('connect');
        const deadline = Date.now() + 4500;
        while (!upstream.writes.length && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        assert.match(upstream.writes[0] ?? '', /host: 127\.0\.0\.1:7880/);
        assert.equal(client.destroyed, false);

        await db.pool.query("UPDATE rooms SET media_region='moscow',media_revision=1 WHERE id='room-1'");
        while (!client.destroyed && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 30));
        }
        assert.equal(client.destroyed, true);
        assert.equal(upstream.destroyed, true);
      }
    );
  }
);

function withConnect(factory: () => unknown, run: () => unknown) {
  // The gate opens its upstream with net.connect; the test swaps in a fake socket.
  const connect = mock.method(net, 'connect', factory);
  return Promise.resolve(run()).finally(() => {
    connect.mock.restore();
  });
}

test('a denied upgrade on a socket that can no longer be written is only closed', () => {
  const server = createGate();
  const client = new FakeSocket({ writable: false });

  server.emit('upgrade', upgradeRequest('/elsewhere'), client, Buffer.alloc(0));

  assert.equal(client.destroyed, true);
  assert.deepEqual(client.writes, []);
});

test('a denied upgrade answers through end() when the socket offers it', () => {
  const server = createGate();
  const client = new FakeSocket();

  server.emit('upgrade', upgradeRequest('/elsewhere'), client, Buffer.alloc(0));

  assert.match(client.writes[0] ?? '', /^HTTP\/1\.1 404 Not Found/);
  assert.equal(client.writableEnded, true);
});

test('a denied upgrade without end() writes the answer and then closes', () => {
  const server = createGate();
  const client = new FakeSocket({ withEnd: false });

  server.emit('upgrade', upgradeRequest('/elsewhere'), client, Buffer.alloc(0));

  assert.match(client.writes[0] ?? '', /^HTTP\/1\.1 404 Not Found/);
  assert.equal(client.destroyed, true);
});

test('a denial that fails to write still closes the socket instead of throwing', () => {
  const server = createGate();
  const client = new FakeSocket({ throwOnWrite: true });

  assert.doesNotThrow(() => server.emit('upgrade', upgradeRequest('/elsewhere'), client, Buffer.alloc(0)));
  assert.equal(client.destroyed, true);
});

test('a client that leaves while authorization is pending never opens an upstream', async () => {
  const server = createGate();
  const client = new FakeSocket();
  let connects = 0;

  await withConnect(
    () => {
      connects += 1;
      return new FakeSocket();
    },
    async () => {
      server.emit('upgrade', upgradeRequest(), client, Buffer.alloc(0));
      client.writable = false;
      await flush();
    }
  );

  assert.equal(connects, 0);
});

test('an upstream that connects after the client left is closed, not written', async () => {
  const server = createGate();
  const client = new FakeSocket();
  const upstream = new FakeSocket();

  await withConnect(
    () => upstream,
    async () => {
      server.emit('upgrade', upgradeRequest(), client, Buffer.alloc(0));
      await flush();
      client.destroyed = true;
      upstream.emit('connect');
    }
  );

  assert.equal(upstream.destroyed, true);
  assert.deepEqual(upstream.writes, []);
});

test('an upstream write that throws tears down both sockets and is logged', async () => {
  const errors: GateError[] = [];
  const server = createGate({ errors });
  const client = new FakeSocket();
  const upstream = new FakeSocket({ throwOnWrite: true });

  await withConnect(
    () => upstream,
    async () => {
      server.emit('upgrade', upgradeRequest(), client, Buffer.from('head'));
      await flush();
      upstream.emit('connect');
    }
  );

  assert.equal(client.destroyed, true);
  assert.equal(upstream.destroyed, true);
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.evt, 'livekit.gate_upstream_failed');
  assert.match(errors[0]?.msg ?? '', /upstream connection failed/);
});

test(
  'an owned widget is reauthorized before forwarding and its established tunnel is fenced on disable',
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const { createTestDatabase } = await import('../../db-harness.ts');
    const db = await createTestDatabase(t);
    await db.pool.query(
      "UPDATE widget_boundary_activation SET widget_boundary_required=true,widget_admission_enabled=true;INSERT INTO rooms(id,kind,empty_since) VALUES('room-1','widget',now())"
    );
    const reauthorizing = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let authorizations = 0;
    const service = createLiveKitAuthGateService({
      pool: db.pool,
      boundary: fake<CredentialBoundaryService>({
        authorizeCredential: async () => {
          authorizations++;
          if (authorizations === 2) {
            reauthorizing.resolve();
            await resume.promise;
          }
          return { ok: true, claims: CLAIMS };
        },
        assertReady: async () => true
      }),
      upstreamUrl: 'ws://127.0.0.1:7880'
    });
    await service.start();
    const server = service.createServer();
    t.after(async () => {
      resume.resolve();
      await service.stop();
      await db.cleanup();
    });
    const opened = Promise.withResolvers<void>();
    const upstream = new FakeSocket();
    const client = new FakeSocket();
    await withConnect(
      () => {
        opened.resolve();
        return upstream;
      },
      async () => {
        server.emit('upgrade', upgradeRequest(), client, Buffer.from('upgrade-head'));
        await opened.promise;
        upstream.emit('connect');
        await reauthorizing.promise;
        assert.equal(upstream.writes.length, 0, 'the JWT must wait for the fresh credential check');
        resume.resolve();
        const deadline = Date.now() + 5000;
        while (upstream.writes.length < 1 && Date.now() < deadline)
          await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(authorizations, 2);
        assert.match(upstream.writes[0] ?? '', /^GET \/rtc\?access_token=/);
        assert.equal(upstream.writes[0]?.includes('vr_gate_credential'), false);
        assert.equal(upstream.writes.length, 1, 'client bytes must wait for LiveKit to switch protocols');
        upstream.emit('data', Buffer.from('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n'));
        assert.equal(upstream.writes[1], 'upgrade-head');
        assert.equal(client.destroyed, false);
        assert.equal(upstream.destroyed, false);

        await db.pool.query(
          'UPDATE widget_boundary_activation SET widget_admission_enabled=false,recovery_generation=recovery_generation+1'
        );
        let acknowledgment: string | null | undefined;
        while (acknowledgment !== '1' && Date.now() < deadline) {
          const owner = await db.pool.query<{ generation: string | null }>(
            "SELECT acknowledged_generation::text AS generation FROM widget_runtime_owners WHERE role='gate'"
          );
          acknowledgment = owner.rows[0]?.generation;
          if (acknowledgment !== '1') await new Promise((resolve) => setTimeout(resolve, 10));
        }
        assert.equal(acknowledgment, '1');
        assert.equal(client.destroyed, true, 'a recovery ACK requires the established widget tunnel to close');
        assert.equal(upstream.destroyed, true);
      }
    );
  }
);

test(
  'widget recovery ACK fences a delayed upstream connect callback and preserves main tunnels',
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const { createTestDatabase } = await import('../../db-harness.ts');
    const { createWidgetRuntimeOwner } = await import('../../../src/domains/rooms/widget-runtime-owner.repository.ts');
    const { runWidgetRecovery } = await import('../../../src/scripts/widget-recovery.ts');
    const db = await createTestDatabase(t);
    await db.pool.query(
      "UPDATE widget_boundary_activation SET widget_boundary_required=true,widget_admission_enabled=true;INSERT INTO rooms(id,kind,empty_since) VALUES('room-1','widget',now()),('main-room','main',now())"
    );
    const api = createWidgetRuntimeOwner({ pool: db.pool, role: 'api', quiesce: async () => true, lost: () => {} });
    await api.start();
    let active: Promise<void> | null = null;
    const timer = setInterval(() => {
      active ??= api.tick().finally(() => {
        active = null;
      });
    }, 20);
    const service = createLiveKitAuthGateService({
      pool: db.pool,
      boundary: fake<CredentialBoundaryService>({
        authorizeCredential: async (credential) => ({
          ok: true,
          claims: { ...CLAIMS, room: credential === 'main' ? 'main-room' : 'room-1' }
        }),
        assertReady: async () => true
      }),
      upstreamUrl: 'ws://127.0.0.1:7880'
    });
    await service.start();
    const server = service.createServer();
    t.after(async () => {
      clearInterval(timer);
      await active;
      await service.stop();
      await api.stop();
      await db.cleanup();
    });
    const upstreams: FakeSocket[] = [];
    await withConnect(
      () => {
        const socket = new FakeSocket();
        upstreams.push(socket);
        return socket;
      },
      async () => {
        const widget = new FakeSocket();
        server.emit('upgrade', upgradeRequest(), widget, Buffer.alloc(0));
        const deadline = Date.now() + 5000;
        while (upstreams.length < 1 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(upstreams.length, 1);
        const main = new FakeSocket();
        const token = [
          Buffer.from('{}').toString('base64url'),
          Buffer.from(
            JSON.stringify({
              sub: 'peer-1',
              nbf: Math.floor(Date.now() / 1000),
              video: { room: 'voice-room-main-room' }
            })
          ).toString('base64url'),
          'sig'
        ].join('.');
        server.emit(
          'upgrade',
          upgradeRequest(`/rtc?access_token=${token}&vr_gate_credential=main`),
          main,
          Buffer.alloc(0)
        );
        while (upstreams.length < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(upstreams.length, 2);
        upstreams[1]?.emit('connect');
        // The gate rechecks membership against PostgreSQL after the upstream dial.
        while (!upstreams[1]?.writes.length && Date.now() < deadline)
          await new Promise((resolve) => setTimeout(resolve, 10));
        assert.match(upstreams[1]?.writes[0] ?? '', /^GET /);
        const receipt = await runWidgetRecovery({
          pool: db.pool,
          media: {
            async listRooms() {
              return [];
            },
            async deleteRoom() {}
          },
          prefix: 'voice-room-',
          command: 'recover'
        });
        assert.equal(receipt.widgetGateQuiescent, true);
        assert.equal(widget.destroyed, true);
        assert.equal(upstreams[0]?.destroyed, true);
        assert.equal(main.destroyed, false);
        assert.equal(upstreams[1]?.destroyed, false);
        upstreams[0]?.emit('connect');
        await flush();
        assert.deepEqual(upstreams[0]?.writes, [], 'old callback cannot send revoked JWT after acknowledged recovery');
      }
    );
  }
);

test(
  'unclassified delayed gate authorization blocks ACK until cancelled and cannot resume after receipt',
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const { createTestDatabase } = await import('../../db-harness.ts');
    const { createWidgetRuntimeOwner } = await import('../../../src/domains/rooms/widget-runtime-owner.repository.ts');
    const { runWidgetRecovery } = await import('../../../src/scripts/widget-recovery.ts');
    const db = await createTestDatabase(t);
    await db.pool.query(
      "UPDATE widget_boundary_activation SET widget_boundary_required=true,widget_admission_enabled=true;INSERT INTO rooms(id,kind,empty_since)VALUES('room-1','widget',now())"
    );
    const api = createWidgetRuntimeOwner({ pool: db.pool, role: 'api', quiesce: async () => true, lost: () => {} });
    await api.start();
    let active: Promise<void> | null = null;
    const timer = setInterval(() => {
      active ??= api.tick().finally(() => {
        active = null;
      });
    }, 20);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const service = createLiveKitAuthGateService({
      pool: db.pool,
      boundary: fake<CredentialBoundaryService>({
        authorizeCredential: async () => {
          await held;
          return { ok: true, claims: CLAIMS };
        },
        assertReady: async () => true
      }),
      upstreamUrl: 'ws://127.0.0.1:7880'
    });
    await service.start();
    const server = service.createServer();
    t.after(async () => {
      release();
      clearInterval(timer);
      await active;
      await service.stop();
      await api.stop();
      await db.cleanup();
    });
    let opened = 0;
    await withConnect(
      () => {
        opened++;
        return new FakeSocket();
      },
      async () => {
        const client = new FakeSocket();
        server.emit('upgrade', upgradeRequest(), client, Buffer.alloc(0));
        let complete = false;
        const recovering = runWidgetRecovery({
          pool: db.pool,
          media: {
            async listRooms() {
              return [];
            },
            async deleteRoom() {}
          },
          prefix: 'voice-room-',
          command: 'recover'
        }).then((result) => {
          complete = true;
          return result;
        });
        await new Promise((resolve) => setTimeout(resolve, 300));
        assert.equal(complete, false, 'unknown pre-auth upgrade prevents acknowledgement');
        // The bounded unknown-auth timeout cancels this handle before a gate ACK may be emitted.
        const receipt = await recovering;
        assert.equal(receipt.widgetGateQuiescent, true);
        assert.equal(client.destroyed, true);
        release();
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.equal(opened, 0, 'late authorization result cannot recreate an upstream after receipt');
      }
    );
  }
);
