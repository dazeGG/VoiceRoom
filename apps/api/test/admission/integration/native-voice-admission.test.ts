import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import http from 'node:http';
import net from 'node:net';
import { json } from 'node:stream/consumers';
import test, { type TestContext } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { AccessToken, TokenVerifier, RoomServiceClient, TrackSource } from 'livekit-server-sdk';
import WebSocket, { WebSocketServer } from 'ws';
import { Type } from 'typebox';
import { Value } from 'typebox/value';
import { SignedIn } from '@voiceroom/shared/contracts/account';
import {
  LiveKitAdmission,
  NativeVoiceAdmission,
  NativeVoiceGeneration,
  NativeVoiceOwnerAdmission,
  NativeVoiceMediaAdmission,
  NativeVoiceRenewal,
  type NativeVoiceAdmissionBody,
  type NativeVoiceMediaSource,
  type NativeVoicePreference,
  type NativeVoiceRenewalBody
} from '@voiceroom/shared/contracts/admission';
import { RoomSnapshot } from '@voiceroom/shared/contracts/realtime';
import { isRecord } from '@voiceroom/shared/guards';
import { createApiRuntime } from '../../../src/app/api-runtime.ts';
import { createGateCredentialSigner } from '../../../src/domains/admission/gate-credential-signer.ts';
import { createLiveKitAuthGateService } from '../../../src/domains/admission/livekit-auth-gate.service.ts';
import { extractAccessToken } from '../../../src/domains/admission/livekit-token-binding.mts';
import { createDbPool } from '../../../src/platform/db/pool.ts';
import { VOICE_EVENTS_MAX } from '../../../src/realtime/voice-track.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { cookieFrom } from '../../fakes/server-process.ts';
import { checked } from '../../helpers/checked.ts';
import { joinVoiceRoom, openWs, sendRawWs, sendWs, waitForClose, waitForWsType } from '../../ws-harness.ts';

const SECRET = 'native-voice-test-gate-secret-at-least-32-bytes';
const API_KEY = 'native-voice-test-key';
const API_SECRET = 'native-voice-test-sfu-secret-at-least-32-bytes';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/139.0.0.0 Electron/39.0.0';
const TARGET = { roomId: 'native-main', peerId: 'native-peer', sessionToken: 's'.repeat(32) };
const OTHER_ROOM = 'native-other-room';
const THIRD_ROOM = 'native-third-room';
const ALIAS = /^native-peer#voice\.[0-9a-f]{32}$/;

async function listen(server: http.Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return address.port;
}

async function close(server: http.Server) {
  if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function until(predicate: () => boolean | Promise<boolean>, message: string, timeoutMs = 5_000) {
  const deadline = performance.now() + timeoutMs;
  while (!(await predicate())) {
    assert.ok(performance.now() < deadline, message);
    await setTimeout(25);
  }
}

// The real auth gate talks to this signaling and Twirp boundary over TCP.
// The fake SFU verifies SDK JWT signatures and exposes exact removals.
async function startSfu() {
  const verifier = new TokenVerifier(API_KEY, API_SECRET);
  const removed: string[] = [];
  const attempts: { identity: string; at: number; source: 'api' | 'gate' }[] = [];
  // Media membership survives a signal socket closing until RoomService removes it.
  const participants = new Map<string, string>();
  const owners = new Map<
    string,
    { sid: string; identity: string; attributes: Record<string, string>; permission: unknown }
  >();
  const faults: {
    remove?: (identity: string, response: http.ServerResponse, source: 'api' | 'gate') => Promise<boolean>;
    get?: (identity: string) => Promise<void>;
  } = {};
  const tunnels = new WebSocketServer({ noServer: true });
  const claims = async (req: http.IncomingMessage) => {
    const token = extractAccessToken(req.url, req.headers);
    if (!token.ok || req.url?.includes('vr_gate_credential')) return null;
    return verifier.verify(token.token).catch(() => null);
  };
  function absent(res: http.ServerResponse) {
    res
      .writeHead(404, { 'content-type': 'application/json' })
      .end('{"code":"not_found","msg":"participant does not exist"}');
  }
  const serve = (source: 'api' | 'gate') => (req: http.IncomingMessage, res: http.ServerResponse) => {
    void (async () => {
      if (req.method === 'POST' && req.url?.endsWith('/ListRooms')) {
        const rooms = [...new Set(participants.values())].map((name) => ({ name }));
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ rooms }));
      } else if (req.method === 'POST' && req.url?.endsWith('/ListParticipants')) {
        const input = await json(req);
        assert.ok(isRecord(input) && typeof input.room === 'string');
        const members = [...participants].flatMap(([identity, room]) => (room === input.room ? [{ identity }] : []));
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ participants: members }));
      } else if (req.method === 'POST' && req.url?.endsWith('/RemoveParticipant')) {
        const input = await json(req);
        assert.ok(isRecord(input) && typeof input.identity === 'string');
        const { identity } = input;
        attempts.push({ identity, at: Date.now(), source });
        if (await faults.remove?.(identity, res, source)) return;
        removed.push(identity);
        const present = participants.delete(identity);
        if (!res.destroyed) {
          owners.delete(identity);
          if (present) res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
          else absent(res);
        }
      } else if (req.method === 'POST' && req.url?.endsWith('/GetParticipant')) {
        const input = await json(req);
        assert.ok(isRecord(input) && typeof input.identity === 'string');
        await faults.get?.(input.identity);
        if (participants.has(input.identity)) {
          res
            .writeHead(200, { 'content-type': 'application/json' })
            .end(JSON.stringify(owners.get(input.identity) ?? input));
        } else absent(res);
      } else if (req.method === 'POST' && req.url?.endsWith('/UpdateParticipant')) {
        const input = await json(req);
        assert.ok(isRecord(input) && typeof input.identity === 'string');
        const member = owners.get(input.identity);
        if (!member) {
          absent(res);
          return;
        }
        member.permission = input.permission;
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(member));
      } else {
        res.writeHead((await claims(req)) ? 200 : 403).end();
      }
    })().catch(() => res.writeHead(500).end());
  };
  const server = http.createServer(serve('gate'));
  const adminServer = http.createServer(serve('api'));
  server.on('upgrade', (req, socket, head) => {
    void claims(req)
      .then((grant) => {
        if (grant?.sub && grant.video?.room) {
          const { sub } = grant;
          const { room } = grant.video;
          tunnels.handleUpgrade(req, socket, head, () => {
            participants.set(sub, room);
            if (sub.includes('#owner.') || sub.includes('#media.'))
              owners.set(sub, {
                sid: 'PA_' + randomUUID(),
                identity: sub,
                attributes: grant.attributes ?? {},
                permission: { canSubscribe: true, canPublish: false, canPublishData: false }
              });
          });
        } else socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      })
      .catch(() => socket.destroy());
  });
  const port = await listen(server);
  const adminPort = await listen(adminServer);
  return {
    verifier,
    removed,
    attempts,
    participants,
    faults,
    port,
    adminPort,
    async stop() {
      for (const tunnel of tunnels.clients) tunnel.terminate();
      tunnels.close();
      await close(server);
      await close(adminServer);
    }
  };
}

async function harness(
  t: TestContext,
  {
    maxVoicePeers = '2',
    reconnectLeaseMs,
    ownerSfuPort
  }: {
    maxVoicePeers?: string;
    reconnectLeaseMs?: number;
    ownerSfuPort?: number;
  } = {}
) {
  const database = await createTestDatabase(t);
  const sfu = await startSfu();
  const createGate = (pool = database.pool) =>
    createLiveKitAuthGateService({
      apiKey: API_KEY,
      apiSecret: API_SECRET,
      pool,
      secret: SECRET,
      superviseWidgets: false,
      upstreamUrl: `ws://127.0.0.1:${ownerSfuPort ?? sfu.port}`
    });
  let gate = createGate();
  let gateServer = gate.createServer();
  const gatePort = await listen(gateServer);
  const env = {
    NATIVE_VOICE_STAGE: 'internal-join',
    NATIVE_VOICE_OWNER_V2: '0',
    NATIVE_VOICE_MIXED_V1: '0',
    NATIVE_VOICE_EXPERIMENTAL_RAW_VIDEO: '0',
    NATIVE_VOICE_ACCOUNT_IDS: '',
    NATIVE_VOICE_DEFAULT_PERCENT: '0',
    NATIVE_VOICE_MAX_COMPANIONS_PER_ROOM: '1',
    MAX_ROOM_PEERS: '2',
    MAX_VOICE_PEERS: maxVoicePeers,
    AUTH_RATE_LIMIT: '0',
    LIVEKIT_GATE_SECRET: SECRET,
    LIVEKIT_GATE_PUBLIC_URL: `ws://127.0.0.1:${gatePort}`,
    LIVEKIT_INTERNAL_URL: `ws://127.0.0.1:${ownerSfuPort ?? sfu.adminPort}`,
    LIVEKIT_API_KEY: API_KEY,
    LIVEKIT_API_SECRET: API_SECRET
  };
  const runtime = createApiRuntime({ env });
  runtime.services.connect({ databaseUrl: database.databaseUrl });
  const app = runtime.createApp({ ...(reconnectLeaseMs && { realtimeReconnectLeaseMs: reconnectLeaseMs }) });
  const sockets = new Set<WebSocket>();
  let apiDatabaseClosed: Promise<void> | undefined;
  t.after(async () => {
    for (const socket of sockets) socket.terminate();
    await app.close();
    await apiDatabaseClosed;
    await runtime.closeStores();
    await gate.stop();
    await close(gateServer);
    await sfu.stop();
    await database.cleanup();
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  assert.ok(address && typeof address !== 'string');
  const apiPort = address.port;

  const post = (url: string, payload: object, cookie?: string) =>
    app.inject({
      method: 'POST',
      url,
      payload,
      headers: { 'user-agent': WINDOWS, ...(cookie && { cookie }) }
    });
  async function signIn(login: string, action = 'register') {
    const response = await post(`/api/auth/${action}`, {
      login,
      password: 'native-voice-password',
      passwordConfirm: 'native-voice-password'
    });
    assert.equal(response.statusCode, action === 'register' ? 201 : 200, response.body);
    const user = checked(SignedIn, response.json<unknown>(), 'auth').user;
    return { cookie: cookieFrom(response.headers['set-cookie']), accountId: user.id };
  }
  const account = await signIn('native-user');
  const owner = await signIn('native-owner');
  env.NATIVE_VOICE_ACCOUNT_IDS = account.accountId;
  await database.pool.query(
    "INSERT INTO rooms(id,kind,is_static,owner_id) VALUES ($1,'main',true,$4),($2,'main',true,$4),($3,'main',true,$4)",
    [TARGET.roomId, OTHER_ROOM, THIRD_ROOM, owner.accountId]
  );
  await database.pool.query("INSERT INTO rooms(id,kind) VALUES ('native-meet','meet')");

  async function socket(cookie?: string) {
    const session = openWs(apiPort, { cookie, headers: { 'User-Agent': WINDOWS } });
    sockets.add(session.ws);
    await session.ready;
    return session;
  }

  async function join(
    cookie = account.cookie,
    target = TARGET,
    supportsReceive = true,
    nativeVoicePreference?: NativeVoicePreference,
    supportsOwner = false,
    supportsMixed = false,
    supportsH264 = false
  ) {
    const session = await socket(cookie);
    const snapshot = await joinVoiceRoom(session, {
      ...target,
      name: 'Native Peer',
      ...(supportsReceive && { nativeVoiceReceive: true, nativeVoicePolicyUpdates: true }),
      ...(supportsOwner && { nativeVoiceOwnerV2: true }),
      ...(supportsMixed && { nativeVoiceMixedV1: true }),
      ...(supportsH264 && { nativeVoiceH264Receive: true }),
      ...(nativeVoicePreference && { nativeVoicePreference })
    });
    const capability = snapshot.payload.nativeVoice;
    assert.ok(capability);
    const body = { ...target, version: 1, generation: capability.generation } as const;
    return { session, snapshot: snapshot.payload, body, capability };
  }

  const admit = (body: NativeVoiceAdmissionBody, cookie: string | null = account.cookie) =>
    post('/api/native-voice/admission', body, cookie ?? undefined);
  const renew = (body: NativeVoiceRenewalBody, cookie: string | null = account.cookie) =>
    post('/api/native-voice/renewal', body, cookie ?? undefined);
  async function issue(body: NativeVoiceAdmissionBody) {
    const reply = await admit(body);
    assert.equal(reply.statusCode, 200, reply.body);
    return checked(NativeVoiceAdmission, reply.json<unknown>(), 'companion admission');
  }

  async function upgrade(admission: Pick<NativeVoiceAdmission, 'url' | 'token'>) {
    const url = new URL(admission.url);
    url.pathname = '/rtc/v1';
    const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${admission.token}` } });
    sockets.add(ws);
    await once(ws, 'open');
    return ws;
  }

  return {
    database,
    env,
    sfu,
    account,
    owner,
    post,
    signIn,
    socket,
    join,
    admit,
    renew,
    issue,
    upgrade,
    async shutdown() {
      for (const socket of sockets) socket.terminate();
      await app.close();
      await runtime.closeStores();
    },
    metrics: async () => (await app.inject('/api/metrics')).body,
    async restartGate(pool = database.pool) {
      await gate.stop();
      await close(gateServer);
      gate = createGate(pool);
      gateServer = gate.createServer();
      return listen(gateServer);
    },
    failApiDatabase() {
      // The registry drops its pool immediately. Its widget owner releases the
      // dedicated connection on app.close(), so defer waiting for pool.end().
      apiDatabaseClosed = runtime.services.close({ error() {} });
    }
  };
}

async function validate(admission: { url: string; token: string }, path = '/rtc/validate', bearer = false) {
  const url = new URL(admission.url);
  url.protocol = 'http:';
  url.pathname = path;
  if (!bearer) url.searchParams.set('access_token', admission.token);
  return (await fetch(url, { headers: bearer ? { Authorization: `Bearer ${admission.token}` } : {} })).status;
}

const skip = !process.env.TEST_DATABASE_URL;

test('owner endpoints share the appropriate per-session budget and report a missing owner', { skip }, async (t) => {
  const h = await harness(t);
  h.env.NATIVE_VOICE_STAGE = 'receive';
  const { body } = await h.join(h.account.cookie, TARGET, true, 'on', true, true, true);
  const seat = { ...body, version: 2 } as const;
  const ownerId = randomUUID();
  const mediaId = randomUUID();
  const request = { ...seat, operationId: randomUUID(), target: 'native', previousLeaseId: null };
  const child = { ...body, leaseId: ownerId, mediaLeaseId: mediaId };
  const raw = { ...seat, leaseId: ownerId, camera: false, screen: false };
  const send = (resource: string, payload: object) =>
    h.post(`/api/native-voice/owner${resource}`, payload, h.account.cookie);
  const empty = await send('/status', seat);
  assert.equal(empty.statusCode, 200, empty.body);
  assert.deepEqual(empty.json<unknown>(), { ok: true, version: 2, leaseId: null, operationId: null, phase: 'none' });
  const foreign = await h.post('/api/native-voice/owner/status', seat, h.owner.cookie);
  assert.equal(foreign.statusCode, 403, foreign.body);
  assert.equal(foreign.json<{ code: string }>().code, 'native_voice_ineligible');

  for (let attempt = 0; attempt < 10; attempt++) assert.equal((await send('', request)).statusCode, 403);
  assert.equal((await send('', request)).statusCode, 429);
  for (let attempt = 1; attempt < 10; attempt++) assert.equal((await send('/status', seat)).statusCode, 200);
  assert.equal((await send('/status', seat)).statusCode, 429);
  assert.equal((await send('/renew', { ...seat, leaseId: ownerId })).statusCode, 429);

  for (let attempt = 0; attempt < 24; attempt++) assert.equal((await send('/raw-video', raw)).statusCode, 403);
  for (const [resource, payload] of [
    ['/raw-video', raw],
    ['/media', { ...body, leaseId: ownerId, operationId: randomUUID(), sources: [] }],
    ['/media/activate', child]
  ] as const) {
    const limited = await send(resource, payload);
    assert.equal(limited.statusCode, 429, limited.body);
    assert.equal(limited.json<{ code: string }>().code, 'rate_limited');
  }
});

test('default-off native ownership accepts canonical credentials from a previous API', { skip }, async (t) => {
  const h = await harness(t);
  h.env.NATIVE_VOICE_STAGE = 'off';
  await h.join(h.account.cookie, TARGET, true, 'on', true, true, true);
  const newCredential = await h.post('/api/livekit-token', TARGET, h.account.cookie);
  assert.equal(newCredential.statusCode, 200, newCredential.body);
  await h.database.pool.query(
    `INSERT INTO livekit_gate_credentials
       (id, room_id, peer_id, principal_type, principal_id, principal_epoch, credential_hash, expires_at)
     VALUES ($1, $2, 'previous-api-peer', 'account', $3, 0, repeat('a',64), now()+interval '1 minute')`,
    [randomUUID(), TARGET.roomId, h.owner.accountId]
  );
});

test('raw owner video grants only requested, budgeted sources on the active lease', { skip }, async (t) => {
  const h = await harness(t);
  h.env.NATIVE_VOICE_STAGE = 'receive';
  h.env.NATIVE_VOICE_OWNER_V2 = '1';
  h.env.NATIVE_VOICE_MIXED_V1 = '1';
  h.env.NATIVE_VOICE_ACCOUNT_IDS = '';
  const { body, session } = await h.join(h.account.cookie, TARGET, true, 'on', true, true, true);
  const seat = { ...body, version: 2 } as const;
  const send = (path: string, payload: object) => h.post('/api/native-voice/owner' + path, payload, h.account.cookie);
  const bootstrap = await send('', { ...seat, operationId: randomUUID(), target: 'native', previousLeaseId: null });
  assert.equal(bootstrap.statusCode, 200, bootstrap.body);
  const owner = checked(NativeVoiceOwnerAdmission, bootstrap.json<unknown>(), 'owner');
  await h.upgrade(owner);
  const bound = { ...seat, leaseId: owner.leaseId };
  const request = { ...bound, camera: true, screen: false };
  const admin = new RoomServiceClient(`http://127.0.0.1:${h.sfu.adminPort}`, API_KEY, API_SECRET);
  const allowed = async () => (await admin.getParticipant(owner.room, owner.identity)).permission?.canPublishSources;
  assert.equal((await send('/raw-video', request)).statusCode, 403);
  h.env.NATIVE_VOICE_EXPERIMENTAL_RAW_VIDEO = '1';
  assert.equal((await send('/raw-video', request)).statusCode, 409);
  const activated = await send('/activate', bound);
  assert.equal(activated.statusCode, 200, activated.body);
  assert.deepEqual(await allowed(), [TrackSource.MICROPHONE]);
  assert.equal((await send('/raw-video', request)).statusCode, 409);
  sendWs(session.ws, 'room.media.request', { ...TARGET, kind: 'camera' });
  await waitForWsType(session.frames, 'room.media.grant', (f) => f.payload.kind === 'camera' && f.payload.granted);
  assert.equal((await send('/raw-video', { ...request, screen: true })).statusCode, 409);
  const granted = await send('/raw-video', request);
  assert.equal(granted.statusCode, 200, granted.body);
  assert.deepEqual(await allowed(), [TrackSource.MICROPHONE, TrackSource.CAMERA]);
  await waitForWsType(session.frames, 'room.media_owners.updated', (f) =>
    f.payload.owners.some((item) => item.identity === owner.identity && item.rawVideo?.[0] === 'camera')
  );
  const crossSeat = await h.post('/api/native-voice/owner/raw-video', request, h.owner.cookie);
  assert.equal(crossSeat.statusCode, 403);
  const mixed = await send('/media', { ...bound, version: 1, operationId: randomUUID(), sources: ['camera'] });
  assert.equal(mixed.statusCode, 409);
  const cutoff = await send('/raw-video', { ...request, camera: false });
  assert.equal(cutoff.statusCode, 200, cutoff.body);
  assert.deepEqual(await allowed(), [TrackSource.MICROPHONE]);
  const restored = await send('/raw-video', request);
  assert.equal(restored.statusCode, 200, restored.body);
  h.sfu.faults.remove = async (id, reply) => {
    if (id !== owner.identity) return false;
    reply.writeHead(503).end();
    return true;
  };
  const incompatible = await h.socket(h.owner.cookie);
  sendWs(incompatible.ws, 'room.join', {
    ...TARGET,
    peerId: 'without-h264',
    name: 'Older receiver',
    nativeVoiceReceive: true,
    nativeVoiceOwnerV2: true,
    nativeVoiceMixedV1: true
  });
  const refused = await waitForWsType(incompatible.frames, 'error');
  assert.equal(refused.error.code, 'room_media_unavailable');
  assert.ok(h.sfu.participants.has(owner.identity));
  h.sfu.faults.remove = async () => false;
  const legacyViewer = await h.join(h.owner.cookie, { ...TARGET, peerId: 'without-h264' }, true, 'on', true, true);
  assert.ok(!legacyViewer.snapshot.nativeVoiceOwners?.owners.some((item) => item.identity === owner.identity));
  assert.ok(h.sfu.removed.includes(owner.identity));
});

test(
  'authenticated managed seat transfers a single-use browser owner to native and drains for a legacy listener',
  { skip, timeout: 120_000 },
  async (t) => {
    const executable = process.env.VR_VOICE_TEST_LIVEKIT,
      sender = process.env.VR_VOICE_TEST_SENDER;
    assert.equal(
      Boolean(executable),
      Boolean(sender),
      'provide both pinned SFU and generated sender for physical signaling'
    );
    const port = 19753;
    if (executable) {
      assert.equal(
        execFileSync(executable, ['--version'], { encoding: 'utf8', windowsHide: true }).trim(),
        'livekit-server version 1.13.11-vr.1'
      );
      const config = [
        `port: ${port}`,
        'rtc:',
        `  tcp_port: ${port + 1}`,
        `  udp_port: ${port + 2}`,
        'keys:',
        `  ${API_KEY}: ${API_SECRET}`
      ].join('\n');
      assert.equal(
        await fetch(`http://127.0.0.1:${port}`).then(
          () => true,
          () => false
        ),
        false,
        'private fixture port occupied'
      );
      const server = spawn(executable, ['--config-body', config, '--bind', '127.0.0.1', '--node-ip', '127.0.0.1'], {
        stdio: 'ignore',
        windowsHide: true
      });
      const closed = once(server, 'close').then(() => undefined);
      t.after(async () => {
        server.kill();
        await closed;
      });
      await until(async () => {
        assert.equal(server.exitCode, null);
        return fetch(`http://127.0.0.1:${port}`).then(
          (r) => r.ok,
          () => false
        );
      }, 'private SFU ready');
    }
    const h = await harness(t, executable ? { ownerSfuPort: port } : {});
    h.env.NATIVE_VOICE_STAGE = 'receive';
    h.env.NATIVE_VOICE_OWNER_V2 = '1';
    h.env.NATIVE_VOICE_MIXED_V1 = '1';
    const { body, session, capability } = await h.join(h.account.cookie, TARGET, true, 'on', true, true);
    assert.equal(capability.ownerV2, true);
    assert.equal(capability.mixedV1, true);
    const seat = { ...body, version: 2 } as const;
    const send = (path: string, payload: object) => h.post('/api/native-voice/owner' + path, payload, h.account.cookie);
    const transfer = async (target: 'browser' | 'native', previousLeaseId: string | null) => {
      const request = { ...seat, operationId: randomUUID(), previousLeaseId, target };
      const response = await send('', request);
      assert.equal(response.statusCode, 200, response.body);
      const owner = checked(NativeVoiceOwnerAdmission, response.json<unknown>(), 'owner');
      const duplicate = await send('', request);
      assert.equal(duplicate.statusCode, 200, duplicate.body);
      assert.deepEqual(duplicate.json<unknown>(), owner);
      return owner;
    };
    const connect = async (owner: NativeVoiceOwnerAdmission, amplitude = 0) => {
      if (!sender) {
        await h.upgrade(owner);
        return async () => {};
      }
      const child = spawn(sender, [owner.url, String(amplitude), '--wait-publish'], {
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true
      });
      const closed = once(child, 'close').then(() => undefined);
      t.after(async () => {
        child.kill();
        await closed;
      });
      const lines = createInterface({ input: child.stdout });
      const ready: Promise<unknown[]> = once(lines, 'line', { signal: AbortSignal.timeout(10_000) });
      child.stdin.write(owner.token + '\n');
      assert.deepEqual(await ready, ['ready']);
      return async () => {
        const line: Promise<unknown[]> = once(lines, 'line', { signal: AbortSignal.timeout(10_000) });
        child.stdin.write('publish\n');
        const [sid] = await line;
        assert.ok(typeof sid === 'string' && /^TR_/.test(sid));
      };
    };
    const first = await transfer('browser', null);
    assert.equal((await send('/activate', { ...seat, leaseId: first.leaseId })).statusCode, 409);
    const writeFirst = await connect(first);
    const ack = await send('/activate', { ...seat, leaseId: first.leaseId });
    assert.equal(ack.statusCode, 200, ack.body);
    await writeFirst();
    const successor = await transfer('native', first.leaseId);
    assert.notEqual(successor.identity, first.identity);
    const retired = await h.database.pool.query<{ phase: string; revoked_at: Date | null }>(
      'SELECT t.phase,c.revoked_at FROM native_voice_owner_transfers t JOIN livekit_gate_credentials c ON c.id=t.id::text WHERE t.id=$1',
      [first.leaseId]
    );
    assert.equal(retired.rows[0]?.phase, 'retired');
    assert.ok(retired.rows[0]?.revoked_at);
    const writeNext = await connect(successor, 8000);
    const next = await send('/activate', { ...seat, leaseId: successor.leaseId });
    assert.equal(next.statusCode, 200, next.body);
    await writeNext();
    h.env.NATIVE_VOICE_MAX_COMPANIONS_PER_ROOM = '2';
    h.env.NATIVE_VOICE_ACCOUNT_IDS = [h.account.accountId, h.owner.accountId].join(',');
    const otherTarget = { ...TARGET, peerId: 'legacy-listener' };
    const other = await h.join(h.owner.cookie, otherTarget, true, 'on', true, true);
    const otherSeat = { ...other.body, version: 2 };
    const otherBootstrap = await h.post(
      '/api/native-voice/owner',
      { ...otherSeat, target: 'native', previousLeaseId: null, operationId: randomUUID() },
      h.owner.cookie
    );
    assert.equal(otherBootstrap.statusCode, 200, otherBootstrap.body);
    const otherOwner = checked(NativeVoiceOwnerAdmission, otherBootstrap.json<unknown>(), 'second owner');
    const writeOther = await connect(otherOwner);
    const otherAck = await h.post(
      '/api/native-voice/owner/activate',
      { ...otherSeat, leaseId: otherOwner.leaseId },
      h.owner.cookie
    );
    assert.equal(otherAck.statusCode, 200, otherAck.body);
    await writeOther();
    const admin = executable ? new RoomServiceClient(`http://127.0.0.1:${port}`, API_KEY, API_SECRET) : undefined;
    if (admin)
      await until(
        async () =>
          (await admin.getParticipant(otherOwner.room, otherOwner.identity)).tracks.some(
            (track) => track.source === TrackSource.MICROPHONE
          ),
        'second microphone visible at SFU'
      );
    const before = await admin?.getParticipant(otherOwner.room, otherOwner.identity);
    const mediaSeat = { ...body, leaseId: successor.leaseId };
    const request = { ...mediaSeat, operationId: randomUUID(), sources: ['camera'] };
    const refused = await send('/media', request);
    assert.equal(refused.statusCode, 409, refused.body);
    assert.equal(refused.json<{ code: string }>().code, 'native_voice_capacity');
    sendWs(session.ws, 'room.media.request', { ...TARGET, kind: 'camera' });
    await waitForWsType(session.frames, 'room.media.grant', (f) => f.payload.kind === 'camera' && f.payload.granted);
    const mediaAdmission = async (payload: object, cookie: string) => {
      const r = await h.post('/api/native-voice/owner/media', payload, cookie);
      assert.equal(r.statusCode, 200, r.body);
      return checked(NativeVoiceMediaAdmission, r.json<unknown>(), 'mixed');
    };
    const camera = await mediaAdmission(request, h.account.cookie);
    assert.deepEqual(await mediaAdmission(request, h.account.cookie), camera);
    const collision = await send('/media', { ...request, operationId: randomUUID() });
    assert.equal(collision.statusCode, 409, collision.body);
    const viewerSeat = { ...other.body, leaseId: otherOwner.leaseId };
    const viewer = await mediaAdmission({ ...viewerSeat, operationId: randomUUID(), sources: [] }, h.owner.cookie);
    const browser = executable ? (await import('../fixtures/native-mixed-browsers.cjs')).mixedBrowsers : undefined;
    const joinBrowser = await browser?.(t);
    const connectMedia = async (grant: NativeVoiceMediaAdmission) => {
      if (joinBrowser) return joinBrowser(grant);
      await h.upgrade(grant);
      return undefined;
    };
    const spectator = await connectMedia(viewer);
    const publisher = await connectMedia(camera);
    const viewerAck = await h.post(
      '/api/native-voice/owner/media/activate',
      { ...viewerSeat, mediaLeaseId: viewer.mediaLeaseId },
      h.owner.cookie
    );
    assert.equal(viewerAck.statusCode, 200, viewerAck.body);
    const child = { ...mediaSeat, mediaLeaseId: camera.mediaLeaseId };
    if (!executable) {
      h.sfu.faults.get = async (identity) => {
        if (identity === camera.identity) throw Error('SFU lookup unavailable');
      };
      try {
        const unavailable = await send('/media/activate', child);
        assert.equal(unavailable.statusCode, 503, unavailable.body);
        assert.equal(unavailable.json<{ code: string }>().code, 'livekit_gate_unavailable');
        const persisted = await h.database.pool.query<{ phase: string }>(
          'SELECT phase FROM native_voice_media_leases WHERE id=$1',
          [camera.mediaLeaseId]
        );
        assert.equal(persisted.rows[0]?.phase, 'ready');
      } finally {
        delete h.sfu.faults.get;
      }
    }
    const cameraAck = await send('/media/activate', child);
    assert.equal(cameraAck.statusCode, 200, cameraAck.body);
    await waitForWsType(session.frames, 'room.media_owners.updated', (f) =>
      f.payload.owners.some((o) => o.identity === successor.identity && o.media?.identity === camera.identity)
    );
    let microphoneSid: string | undefined;
    if (publisher && spectator && admin) {
      await publisher.publish('camera');
      await until(() => spectator.seen(camera.identity, 'camera'), 'second client decoded the managed camera', 10000);
      await until(
        () => spectator.heard(successor.identity, 'microphone'),
        'second client decoded the native microphone'
      );
      const ownerAtCamera = await admin.getParticipant(successor.room, successor.identity);
      assert.deepEqual(
        ownerAtCamera.tracks.map((track) => track.source),
        [TrackSource.MICROPHONE]
      );
      microphoneSid = ownerAtCamera.tracks[0]?.sid;
      assert.ok(microphoneSid);
      assert.deepEqual(
        (await admin.getParticipant(camera.room, camera.identity)).tracks.map((t) => t.source),
        [TrackSource.CAMERA]
      );
      assert.equal((await admin.getParticipant(viewer.room, viewer.identity)).permission?.canPublish, false);
    }
    await assert.rejects(
      h.database.pool.query(
        `INSERT INTO livekit_gate_credentials
      (id,room_id,peer_id,principal_type,principal_id,principal_epoch,credential_hash,expires_at,metadata)
      SELECT $1,room_id,'old-reader','account',principal_id,principal_epoch,$2,expires_at,'{"ownerCompatible":true}'::jsonb
      FROM livekit_gate_credentials WHERE id=$3`,
        [randomUUID(), '0'.repeat(64), camera.mediaLeaseId]
      ),
      /Mixed media cutoff is pending/
    );
    const removed = await send('/media/retire', child);
    assert.equal(removed.statusCode, 200, removed.body);
    sendWs(session.ws, 'room.media.request', { ...TARGET, kind: 'camera' });
    await waitForWsType(session.frames, 'room.media.grant', (f) => f.payload.kind === 'camera' && f.payload.granted);
    sendWs(session.ws, 'room.media.request', { ...TARGET, kind: 'screen' });
    await waitForWsType(session.frames, 'room.media.grant', (f) => f.payload.kind === 'screen' && f.payload.granted);
    const sources: NativeVoiceMediaSource[] = ['camera', 'screen_share', 'screen_share_audio'];
    const rotated = await mediaAdmission({ ...request, operationId: randomUUID(), sources }, h.account.cookie);
    assert.notEqual(rotated.identity, camera.identity);
    assert.equal((await send('/media/activate', child)).statusCode, 409);
    assert.equal((await send('/media/retire', child)).statusCode, 200);
    const screen = await connectMedia(rotated);
    assert.equal((await send('/media/activate', { ...mediaSeat, mediaLeaseId: rotated.mediaLeaseId })).statusCode, 200);
    if (admin && screen && spectator) {
      await assert.rejects(admin.getParticipant(camera.room, camera.identity));
      await screen.publish(...sources);
      await until(
        async () =>
          (await spectator.seen(rotated.identity, 'camera')) &&
          (await spectator.seen(rotated.identity, 'screen_share')) &&
          (await spectator.heard(rotated.identity, 'screen_share_audio')),
        'viewer decoded the replacement camera, screen and screen audio together'
      );
      assert.deepEqual(
        new Set((await admin.getParticipant(rotated.room, rotated.identity)).tracks.map((t) => t.source)),
        new Set([TrackSource.CAMERA, TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO])
      );
      const ownerWithScreen = await admin.getParticipant(successor.room, successor.identity);
      assert.deepEqual(
        ownerWithScreen.tracks.map((track) => [track.source, track.sid]),
        [[TrackSource.MICROPHONE, microphoneSid]]
      );
    }
    const latest = await send('/status', seat);
    assert.equal(latest.json<{ leaseId: string }>().leaseId, successor.leaseId);
    const stale = await send('/legacy', { ...seat, leaseId: first.leaseId });
    assert.equal(stale.statusCode, 409);
    const personal = await send('/legacy', { ...seat, leaseId: successor.leaseId });
    assert.equal(personal.statusCode, 200, personal.body);
    h.env.NATIVE_VOICE_ACCOUNT_IDS = h.owner.accountId;
    const disabledStatus = await send('/status', seat);
    assert.equal(disabledStatus.json<{ leaseId: string }>().leaseId, successor.leaseId);
    const recovered = await h.post('/api/livekit-token', TARGET, h.account.cookie);
    assert.equal(recovered.statusCode, 200, recovered.body);
    assert.equal(
      (
        await h.database.pool.query<{ phase: string }>('SELECT phase FROM native_voice_owner_transfers WHERE id=$1', [
          successor.leaseId
        ])
      ).rows[0]?.phase,
      'retired'
    );
    const ordinary = checked(LiveKitAdmission, recovered.json<unknown>(), 'canonical');
    const grants = await h.sfu.verifier.verify(ordinary.token);
    assert.deepEqual(
      new Set(grants.video?.canPublishSources),
      new Set(['camera', 'microphone', 'screen_share', 'screen_share_audio'])
    );
    assert.equal(
      (
        await h.database.pool.query<{ phase: string }>('SELECT phase FROM native_voice_owner_transfers WHERE id=$1', [
          otherOwner.leaseId
        ])
      ).rows[0]?.phase,
      'active'
    );
    if (admin && before) {
      const after = await admin.getParticipant(otherOwner.room, otherOwner.identity);
      assert.equal(after.sid, before.sid);
      assert.ok(
        after.tracks.some(
          (track) =>
            track.source === TrackSource.MICROPHONE && before.tracks.some((initial) => initial.sid === track.sid)
        )
      );
    }
    const v2Only = await h.join(h.account.cookie, TARGET, true, 'on', true, false);
    assert.equal(v2Only.capability.mixedV1, undefined);
    assert.deepEqual(v2Only.snapshot.peers.map((peer) => peer.id).sort(), [TARGET.peerId, otherTarget.peerId].sort());
    const compatible = await h.database.pool.query<{ phase: string }>(
      'select phase from native_voice_media_leases where id=$1',
      [viewer.mediaLeaseId]
    );
    assert.equal(compatible.rows[0]?.phase, 'retired', 'V2-only entry drained view-only child before snapshot');
    if (admin && before) {
      assert.equal((await admin.getParticipant(otherOwner.room, otherOwner.identity)).sid, before.sid);
      await assert.rejects(admin.getParticipant(viewer.room, viewer.identity));
    }
    await h.join(h.owner.cookie, otherTarget, false);
    assert.equal(
      (
        await h.database.pool.query<{ mode: string }>('SELECT mode FROM native_voice_owner_rooms WHERE room_id=$1', [
          TARGET.roomId
        ])
      ).rows[0]?.mode,
      'legacy'
    );
    assert.equal((await send('/renew', { ...seat, leaseId: successor.leaseId })).statusCode, 403);
    const canonical = await h.post('/api/livekit-token', TARGET, h.account.cookie);
    assert.equal(canonical.statusCode, 200, canonical.body);
  }
);

test('cold canonical recovery retires the previous microphone when the owner flag is disabled', { skip }, async (t) => {
  const h = await harness(t);
  h.env.NATIVE_VOICE_STAGE = 'receive';
  h.env.NATIVE_VOICE_OWNER_V2 = '1';
  const { body } = await h.join(h.account.cookie, TARGET, true, 'on', true);
  const seat = { ...body, version: 2 };
  const request = await h.post(
    '/api/native-voice/owner',
    { ...seat, target: 'native', previousLeaseId: null, operationId: randomUUID() },
    h.account.cookie
  );
  const owner = checked(NativeVoiceOwnerAdmission, request.json<unknown>(), 'owner');
  await h.upgrade(owner);
  assert.equal(
    (await h.post('/api/native-voice/owner/activate', { ...seat, leaseId: owner.leaseId }, h.account.cookie))
      .statusCode,
    200
  );
  h.env.NATIVE_VOICE_OWNER_V2 = '0';
  const status = await h.post('/api/native-voice/owner/status', seat, h.account.cookie);
  assert.equal(status.json<{ leaseId: string }>().leaseId, owner.leaseId);
  const recovered = await h.post('/api/livekit-token', TARGET, h.account.cookie);
  assert.equal(recovered.statusCode, 200, recovered.body);
  assert.ok(h.sfu.removed.includes(owner.identity));
  const browser = { ...TARGET, peerId: 'ordinary-browser', sessionToken: 'b'.repeat(32) };
  await h.join(h.owner.cookie, browser, true, 'default', true);
  const browserCredential = await h.post('/api/livekit-token', browser, h.owner.cookie);
  assert.equal(browserCredential.statusCode, 200, browserCredential.body);
});
test('moderator mute retires the managed microphone identity and prevents another promotion', { skip }, async (t) => {
  const h = await harness(t);
  h.env.NATIVE_VOICE_STAGE = 'receive';
  h.env.NATIVE_VOICE_OWNER_V2 = '1';
  const { body } = await h.join(h.account.cookie, TARGET, true, 'on', true);
  const seat = { ...body, version: 2 };
  const response = await h.post(
    '/api/native-voice/owner',
    { ...seat, target: 'native', previousLeaseId: null, operationId: randomUUID() },
    h.account.cookie
  );
  const owner = checked(NativeVoiceOwnerAdmission, response.json<unknown>(), 'owner');
  await h.upgrade(owner);
  const activate = () =>
    h.post('/api/native-voice/owner/activate', { ...seat, leaseId: owner.leaseId }, h.account.cookie);
  assert.equal((await activate()).statusCode, 200);
  const mute = await h.post(
    '/api/rooms/' + TARGET.roomId + '/server-mute',
    { peerId: TARGET.peerId, muted: true },
    h.owner.cookie
  );
  assert.equal(mute.statusCode, 200, mute.body);
  assert.equal(
    (
      await h.database.pool.query<{ phase: string }>('SELECT phase FROM native_voice_owner_transfers WHERE id=$1', [
        owner.leaseId
      ])
    ).rows[0]?.phase,
    'retired'
  );
  assert.ok(h.sfu.removed.includes(owner.identity));
  assert.notEqual((await activate()).statusCode, 200);
});
test('only a companion can delegate signed credential expiry to its stored lease', () => {
  const signer = createGateCredentialSigner({ secret: SECRET });
  const input = {
    expiresAt: null,
    peerId: TARGET.peerId,
    principalEpoch: 0,
    principalId: 'native-user',
    principalType: 'account',
    roomId: TARGET.roomId
  };
  assert.throws(() => signer.sign(input), /Invalid gate credential epoch or time claims/);
  const verified = signer.verify(signer.sign({ ...input, companion: true }));
  assert.equal(verified.ok, true);
  assert.equal(verified.claims.exp, null);
});

test(
  'receive rollout needs the announced capability and accepts authenticated opt-in with client-supplied desktop metadata',
  { skip },
  async (t) => {
    const h = await harness(t);
    h.env.NATIVE_VOICE_STAGE = 'receive';
    h.env.NATIVE_VOICE_ACCOUNT_IDS = '';
    const { body: disabled } = await h.join(h.account.cookie, TARGET, true, 'default');
    assert.equal((await h.admit(disabled)).json<{ code: string }>().code, 'native_voice_ineligible');

    const enabled = await h.join(h.account.cookie, TARGET, true, 'on');
    assert.equal(enabled.capability.stage, 'receive');
    await h.issue(enabled.body);

    h.env.NATIVE_VOICE_DEFAULT_PERCENT = '100';
    const unsupported = await h.join(h.account.cookie, TARGET, false, 'on');
    assert.equal(unsupported.capability.stage, 'off');
    assert.equal((await h.admit(unsupported.body)).statusCode, 403);
    const optedOut = await h.join(h.account.cookie, TARGET, true, 'off');
    assert.equal(optedOut.capability.stage, 'off');
    assert.equal((await h.admit(optedOut.body)).json<{ code: string }>().code, 'native_voice_ineligible');
    assert.equal((await h.admit(enabled.body)).json<{ code: string }>().code, 'native_voice_ineligible');

    const guest = await h.socket();
    const guestTarget = { ...TARGET, peerId: 'native-guest', sessionToken: 'g'.repeat(32) };
    const snapshot = await joinVoiceRoom(guest, {
      ...guestTarget,
      name: 'Guest',
      nativeVoiceReceive: true,
      nativeVoicePreference: 'on'
    });
    assert.equal(snapshot.payload.nativeVoice, undefined);
  }
);

test('room and account caps hold across concurrent companion admissions', { skip }, async (t) => {
  const h = await harness(t, { maxVoicePeers: '5' });
  h.env.NATIVE_VOICE_STAGE = 'receive';
  h.env.NATIVE_VOICE_DEFAULT_PERCENT = '100';
  const first = await h.join();
  const otherSeats = await Promise.all(
    [OTHER_ROOM, THIRD_ROOM].map((roomId) => h.join(h.account.cookie, { ...TARGET, roomId }))
  );
  const results = await Promise.all([first, ...otherSeats].map(({ body }) => h.admit(body)));
  assert.deepEqual(results.map(({ statusCode }) => statusCode).sort(), [200, 200, 409]);
  const winnerIndex = results.findIndex(({ statusCode }) => statusCode === 200);
  const winner = [first, ...otherSeats][winnerIndex];
  assert.ok(winner);

  const otherAccount = await h.join(h.owner.cookie, { ...winner.body, peerId: 'other-account' });
  const refused = await h.admit(otherAccount.body, h.owner.cookie);
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.json<{ code: string }>().code, 'native_voice_capacity');
});

test('admission and renewal have independent session and account request limits', { skip }, async (t) => {
  const h = await harness(t);
  h.env.NATIVE_VOICE_STAGE = 'receive';
  const { body } = await h.join();
  const { leaseId } = await h.issue(body);
  assert.ok(leaseId);
  const input = { ...body, leaseId };
  const sessions = [
    h.account.cookie,
    ...(await Promise.all(Array.from({ length: 3 }, () => h.signIn('native-user', 'login')))).map(
      ({ cookie }) => cookie
    )
  ];
  const assertLimited = (reply: Awaited<ReturnType<typeof h.admit>>) => {
    assert.equal(reply.statusCode, 429, reply.body);
    const failure = reply.json<{ code: string; retryAfterSeconds: number }>();
    assert.equal(failure.code, 'rate_limited');
    assert.ok(failure.retryAfterSeconds > 0 && failure.retryAfterSeconds <= 60);
    assert.equal(reply.headers['retry-after'], String(failure.retryAfterSeconds));
  };
  const [first, second, third, fourth] = sessions;
  assert.ok(first && second && third && fourth);
  for (let i = 0; i < 9; i += 1) assert.equal((await h.admit(body, first)).statusCode, 409);
  assertLimited(await h.admit(body, first));
  for (let i = 0; i < 10; i += 1) assert.equal((await h.admit(body, second)).statusCode, 409);
  assertLimited(await h.admit(body, third));
  for (let i = 0; i < 10; i += 1) assert.equal((await h.renew(input, first)).statusCode, 200);
  assertLimited(await h.renew(input, first));
  for (let i = 0; i < 10; i += 1) assert.equal((await h.renew(input, second)).statusCode, 409);
  for (let i = 0; i < 4; i += 1) assert.equal((await h.renew(input, third)).statusCode, 409);
  assertLimited(await h.renew(input, fourth));
  assert.equal((await h.admit(body, h.owner.cookie)).statusCode, 403);
  assert.equal((await h.renew(input, h.owner.cookie)).statusCode, 409);
});

const voicePoll = {
  ...TARGET,
  rttMs: null,
  jitterBufferMs: null,
  uplink: { packets: 0, lost: 0 },
  transport: null,
  heard: []
};

test(
  'native poll and leave claims from a seat without an issued lease are dropped and counted',
  { skip },
  async (t) => {
    const h = await harness(t);
    h.env.NATIVE_VOICE_STAGE = 'off';
    const joined = await h.join();
    const nativeVoice = { started: true, handedOff: true, fallback: 'helper_fault' } as const;
    const count = async (suffix: string) =>
      Number((await h.metrics()).match(new RegExp(`^voice_room_api_native_voice_${suffix} (\\d+)$`, 'm'))?.[1] ?? 0);
    const dropped = await count('reports_dropped_total');
    const started = await count('started_total');
    const handedOff = await count('handed_off_total');
    const fallback = await count('fallbacks_total\\{reason="helper_fault"\\}');
    sendWs(joined.session.ws, 'room.voice.report', {
      ...voicePoll,
      nativeVoice,
      receiveEngine: 'native',
      nativeHeard: { concealedSamples: 111, gaps: 7 }
    });
    sendWs(joined.session.ws, 'room.leave', { ...TARGET, nativeVoice });
    const samples = () =>
      h.database.pool.query<{ receive_engine: string | null; native_heard_concealed: number | null }>(
        'SELECT receive_engine, native_heard_concealed FROM voice_session_samples'
      );
    await until(async () => (await samples()).rows.length > 0, 'stay saved');
    assert.deepEqual((await samples()).rows, [{ receive_engine: null, native_heard_concealed: null }]);
    assert.equal(await count('reports_dropped_total'), dropped + 2);
    assert.equal(await count('started_total'), started);
    assert.equal(await count('handed_off_total'), handedOff);
    assert.equal(await count('fallbacks_total\\{reason="helper_fault"\\}'), fallback);
    assert.equal((await h.database.pool.query('SELECT 1 FROM voice_call_events')).rowCount, 0);
  }
);

test(
  'native receive milestones and fallback count once across polls and leave, and the database keeps the reason',
  { skip },
  async (t) => {
    const h = await harness(t);
    h.env.NATIVE_VOICE_STAGE = 'receive';
    const joined = await h.join();
    const admission = await h.issue(joined.body);
    const poll = voicePoll;
    sendWs(joined.session.ws, 'room.voice.report', { ...poll, nativeVoice: { started: true } });
    const active = { started: true, handedOff: true } as const;
    sendWs(joined.session.ws, 'room.voice.report', { ...poll, receiveEngine: 'native', nativeVoice: active });
    await until(
      async () => /^voice_room_api_native_voice_handed_off_total 1$/m.test(await h.metrics()),
      'initial handoff counted'
    );
    const rejoined = await h.join();
    await until(async () => {
      const { rows } = await h.database.pool.query<{ retired_at: Date | null }>(
        'SELECT retired_at FROM native_voice_leases WHERE id=$1',
        [admission.leaseId]
      );
      return !rows.length || Boolean(rows[0]?.retired_at);
    }, 'previous generation lease retired');
    const nativeVoice = { ...active, fallback: 'helper_fault' } as const;
    sendWs(rejoined.session.ws, 'room.voice.report', { ...poll, receiveEngine: 'native', nativeVoice });
    sendWs(rejoined.session.ws, 'room.leave', { ...TARGET, nativeVoice });

    const events = () =>
      h.database.pool.query<{ kind: string; native_fallback_reason: string }>(
        'SELECT kind, native_fallback_reason FROM voice_call_events'
      );
    await until(async () => (await events()).rows.length > 0, 'leave persists native fallback');
    assert.deepEqual((await events()).rows, [{ kind: 'native_fallback', native_fallback_reason: 'helper_fault' }]);
    const samples = await h.database.pool.query<{ receive_engine: string }>(
      'SELECT receive_engine FROM voice_session_samples'
    );
    assert.ok(samples.rows.length > 0 && samples.rows.every((row) => row.receive_engine === 'native'));
    const output = await h.metrics();
    assert.match(output, /^voice_room_api_native_voice_started_total 1$/m);
    assert.match(output, /^voice_room_api_native_voice_handed_off_total 1$/m);
    assert.match(output, /^voice_room_api_native_voice_fallbacks_total\{reason="helper_fault"\} 1$/m);

    const next = await h.join(h.account.cookie, { ...TARGET, roomId: OTHER_ROOM });
    await h.issue(next.body);
    sendWs(next.session.ws, 'room.leave', {
      ...TARGET,
      roomId: OTHER_ROOM,
      nativeVoice: { fallback: 'start_refused' }
    });
    await until(async () => (await events()).rows.length === 2, 'fallback before the first poll survives leave');
    assert.match(await h.metrics(), /^voice_room_api_native_voice_fallbacks_total\{reason="start_refused"\} 1$/m);
  }
);

test("an owner seat's polls are accepted, and its precise cause and helper code are stored", { skip }, async (t) => {
  const h = await harness(t);
  h.env.NATIVE_VOICE_STAGE = 'receive';
  h.env.NATIVE_VOICE_OWNER_V2 = '1';
  h.env.NATIVE_VOICE_ACCOUNT_IDS = '';
  const { body, session } = await h.join(h.account.cookie, TARGET, true, 'on', true);
  const bootstrap = await h.post(
    '/api/native-voice/owner',
    { ...body, version: 2, operationId: randomUUID(), target: 'native', previousLeaseId: null },
    h.account.cookie
  );
  assert.equal(bootstrap.statusCode, 200, bootstrap.body);
  // `fallback` is what an older API would keep; `cause` is what this one stores.
  const nativeVoice = {
    started: true,
    fallback: 'update_failed',
    cause: 'capture_failed',
    code: 'device-lost'
  } as const;
  sendWs(session.ws, 'room.voice.report', { ...voicePoll, nativeVoice });
  sendWs(session.ws, 'room.leave', { ...TARGET, nativeVoice });
  const events = () =>
    h.database.pool.query<{ native_fallback_reason: string; native_fallback_code: string }>(
      "SELECT native_fallback_reason, native_fallback_code FROM voice_call_events WHERE kind = 'native_fallback'"
    );
  await until(async () => (await events()).rows.length > 0, 'owner fallback stored');
  assert.deepEqual((await events()).rows, [
    { native_fallback_reason: 'capture_failed', native_fallback_code: 'device-lost' }
  ]);
  assert.match(await h.metrics(), /^voice_room_api_native_voice_fallbacks_total\{reason="capture_failed"\} 1$/m);
});

for (const end of ['leave', 'kick', 'ban', 'disconnect', 'room switch', 'shutdown'] as const) {
  test(`terminal fallback survives event churn and is flushed on ${end}`, { skip }, async (t) => {
    const h = await harness(t, { reconnectLeaseMs: end === 'disconnect' ? 1_000 : 30_000 });
    h.env.NATIVE_VOICE_STAGE = 'receive';
    const { body, session } = await h.join();
    await h.issue(body);
    const nativeVoice = { fallback: 'start_refused' } as const;
    sendWs(session.ws, 'room.voice.report', { ...voicePoll, nativeVoice });
    const before = session.frames.length;
    for (let i = 0; i <= VOICE_EVENTS_MAX; i += 1) {
      sendWs(session.ws, 'room.peer.update', { ...TARGET, patch: { camera: i % 2 === 0 } });
    }
    await until(
      () =>
        session.frames.slice(before).filter((frame) => frame.type === 'room.peer.updated').length > VOICE_EVENTS_MAX,
      'all camera changes processed'
    );
    if (end === 'leave') sendWs(session.ws, 'room.leave', { ...TARGET, nativeVoice });
    else if (end === 'kick' || end === 'ban') {
      const response = await h.post(`/api/rooms/${TARGET.roomId}/${end}`, { peerId: TARGET.peerId }, h.owner.cookie);
      assert.equal(response.statusCode, end === 'kick' ? 200 : 201, response.body);
    } else if (end === 'disconnect') session.ws.terminate();
    else if (end === 'room switch') {
      await joinVoiceRoom(session, { ...TARGET, roomId: OTHER_ROOM, name: 'Native Peer' });
    } else await h.shutdown();

    const events = () =>
      h.database.pool.query<{ kind: string; native_fallback_reason: string | null }>(
        `SELECT e.kind, e.native_fallback_reason
       FROM voice_call_events e JOIN voice_sessions s ON s.id = e.stay_id
       WHERE s.room_id = $1`,
        [TARGET.roomId]
      );
    await until(async () => (await events()).rows.length === VOICE_EVENTS_MAX, 'the stay and its events are saved');
    const kept = (await events()).rows.filter(({ kind }) => kind === 'native_fallback');
    assert.deepEqual(kept, [{ kind: 'native_fallback', native_fallback_reason: 'start_refused' }]);
  });
}

test(
  'receive rollout keeps active snapshots readable by a P0 renderer that did not announce support',
  { skip },
  async (t) => {
    const h = await harness(t);
    h.env.NATIVE_VOICE_STAGE = 'receive';
    const p0 = await h.join(h.account.cookie, TARGET, false);
    const p0Snapshot = Type.Object({
      ...RoomSnapshot.properties,
      nativeVoice: Type.Optional(
        Type.Object({
          version: Type.Literal(1),
          stage: Type.Union([Type.Literal('off'), Type.Literal('internal-join')]),
          generation: NativeVoiceGeneration
        })
      )
    });
    assert.ok(Value.Check(p0Snapshot, p0.snapshot));
    assert.equal(p0.capability.stage, 'internal-join');
    const p1 = await h.join();
    assert.equal(p1.capability.stage, 'receive');
    assert.equal(Value.Check(p0Snapshot, p1.snapshot), false);
  }
);

test(
  'P0 admission is limited to the allowlisted Windows desktop voice generation and both session credentials',
  { skip },
  async (t) => {
    const h = await harness(t);
    const noSeat = { ...TARGET, version: 1, generation: '0'.repeat(32) } as const;
    assert.equal((await h.admit(noSeat, null)).statusCode, 401);
    assert.equal((await h.admit(noSeat)).statusCode, 409);
    const guest = await h.socket();
    const guestTarget = { ...TARGET, peerId: 'native-guest' };
    const guestSnapshot = await joinVoiceRoom(guest, { ...guestTarget, name: 'Guest' });
    assert.equal(guestSnapshot.payload.nativeVoice, undefined);
    assert.equal((await h.admit({ ...noSeat, ...guestTarget }, null)).statusCode, 401);
    assert.equal((await h.admit({ ...noSeat, ...guestTarget })).statusCode, 409);
    assert.equal((await h.admit({ ...noSeat, roomId: 'native-meet' })).statusCode, 404);

    const { session, body, capability } = await h.join();
    assert.equal(capability.stage, 'internal-join');
    const otherSession = await h.signIn('native-user', 'login');
    assert.equal((await h.admit(body, otherSession.cookie)).statusCode, 409);
    assert.equal((await h.admit({ ...body, sessionToken: 'x'.repeat(32) })).statusCode, 409);
    assert.equal((await h.admit({ ...body, generation: '0'.repeat(32) })).statusCode, 409);
    h.env.NATIVE_VOICE_STAGE = 'off';
    assert.equal((await h.admit(body)).json<{ code: string }>().code, 'native_voice_off');
    h.env.NATIVE_VOICE_STAGE = 'internal-join';
    h.env.NATIVE_VOICE_ACCOUNT_IDS = h.owner.accountId;
    assert.equal((await h.admit(body)).json<{ code: string }>().code, 'native_voice_ineligible');
    h.env.NATIVE_VOICE_ACCOUNT_IDS = h.account.accountId;

    for (const peerId of ['native-peer#voice', 'native-peer#voice.' + 'a'.repeat(32), 'native-peer#other']) {
      const response = await h.post('/api/livekit-token', { ...TARGET, peerId }, h.account.cookie);
      assert.equal(response.statusCode, 400);
      const since = session.frames.length;
      sendRawWs(session.ws, { type: 'room.join', id: peerId, payload: { ...TARGET, peerId, name: 'Forged' } });
      await waitForWsType(session.frames, 'error', (frame) => frame.error.code === 'invalid_peer_id', 5_000, since);
    }
    const replacement = await h.join();
    assert.notEqual(replacement.body.generation, body.generation);
    assert.equal((await h.admit(body)).statusCode, 409);
    assert.match((await h.issue(replacement.body)).identity, ALIAS);
  }
);

test('receive-stage leases use the exact JWT pair and subscribe-only grants', { skip }, async (t) => {
  const h = await harness(t);
  h.env.NATIVE_VOICE_STAGE = 'receive';
  h.env.NATIVE_VOICE_ACCOUNT_IDS = [h.account.accountId, h.owner.accountId].join(',');
  const { session, body, capability } = await h.join();
  assert.equal(capability.stage, 'receive');
  const canonicalReply = await h.post('/api/livekit-token', { ...TARGET, name: 'Native Peer' }, h.account.cookie);
  assert.equal(canonicalReply.statusCode, 200, canonicalReply.body);
  const canonical = checked(LiveKitAdmission, canonicalReply.json<unknown>(), 'canonical admission');
  const [first, second] = await Promise.all([h.admit(body), h.admit(body)]);
  assert.deepEqual([first.statusCode, second.statusCode].sort(), [200, 409]);
  const admission = checked(
    NativeVoiceAdmission,
    (first.statusCode === 200 ? first : second).json<unknown>(),
    'admission'
  );
  assert.match(admission.identity, ALIAS);
  const { identity } = admission;
  assert.equal(admission.generation, body.generation);
  assert.equal(admission.ttlSeconds, 600, 'the initial JWT covers the LiveKit refresh interval');
  assert.ok(admission.expiresAt > Date.now() && admission.expiresAt <= Date.now() + 60_000);
  const parsed = await h.sfu.verifier.verify(admission.token);
  assert.equal(parsed.video?.canPublish, false);
  assert.equal(parsed.video?.canPublishData, false);
  assert.equal(parsed.video?.canSubscribe, true);
  assert.equal(parsed.video?.hidden, true, 'LiveKit omits the companion from legacy participant lists and updates');
  assert.equal(parsed.sub, identity);
  assert.equal(parsed.attributes?.vr_native_voice_lease, admission.leaseId);
  assert.equal(identity, `${TARGET.peerId}#voice.${parsed.attributes?.vr_native_voice_lease?.replaceAll('-', '')}`);
  assert.equal(await validate(admission), 200);
  assert.equal(await validate(admission, '/rtc/v1/validate', true), 200);
  assert.equal(await validate({ ...admission, token: canonical.token }), 403);
  assert.equal(await validate({ ...canonical, token: admission.token }), 403);
  for (const [forgedIdentity, grant, attributes] of [
    ['native-peer#other', parsed.video, parsed.attributes],
    [identity, { ...parsed.video, canPublish: true }, parsed.attributes],
    [identity, { ...parsed.video, hidden: false }, parsed.attributes],
    [identity, parsed.video, { vr_native_voice_lease: 'another-issuance' }]
  ] as const) {
    const forged = new AccessToken(API_KEY, API_SECRET, {
      identity: forgedIdentity,
      ...(attributes && { attributes })
    });
    forged.addGrant({ ...grant, room: admission.room, roomJoin: true });
    assert.equal(await validate({ ...admission, token: await forged.toJwt() }), 403);
  }
  const refresh = new AccessToken(API_KEY, API_SECRET, {
    identity,
    ...(parsed.attributes && { attributes: parsed.attributes })
  });
  refresh.addGrant({ ...parsed.video, room: admission.room, roomJoin: true });
  assert.equal(await validate({ ...admission, token: await refresh.toJwt() }), 200);
  const companion = await h.upgrade(admission);
  const mapping = await waitForWsType(session.frames, 'room.companions.updated');
  assert.deepEqual(mapping.payload.companions, [{ identity, peerId: TARGET.peerId }]);
  const otherTarget = { ...TARGET, peerId: 'native-other', sessionToken: 'o'.repeat(32) };
  const other = await h.join(h.owner.cookie, otherTarget);
  assert.equal(other.capability.stage, 'receive');
  assert.equal(other.snapshot.peers.length, 2, 'a companion leaves a canonical room and voice seat free');
  assert.deepEqual(other.snapshot.nativeVoiceCompanions?.companions, mapping.payload.companions);
  const overCapacity = await h.admit(other.body, h.owner.cookie);
  assert.equal(overCapacity.statusCode, 409);
  assert.equal(overCapacity.json<{ code: string }>().code, 'native_voice_capacity', overCapacity.body);

  const closed = waitForClose(companion);
  h.env.NATIVE_VOICE_STAGE = 'off';
  await closed;
  await until(() => h.sfu.removed.includes(identity), 'switch-off removes the SFU participant');
  assert.equal(await validate(admission), 403);
  assert.equal(await validate(canonical), 200, 'retirement revokes only the companion credential');
  const cleared = await waitForWsType(
    session.frames,
    'room.companions.updated',
    (frame) => frame.payload.companions.length === 0
  );
  assert.deepEqual(cleared.payload.companions, []);
  h.env.NATIVE_VOICE_STAGE = 'internal-join';
  assert.equal((await h.admit(body)).statusCode, 409, 'the retiring participant still occupies a slot');
  await until(
    async () => {
      const { rowCount } = await h.database.pool.query('SELECT id FROM native_voice_leases WHERE room_id = $1', [
        TARGET.roomId
      ]);
      return rowCount === 0;
    },
    'the slot is released after final SFU removal',
    12_000
  );
  const next = await h.issue(body);
  assert.notEqual(next.identity, identity);
  assert.equal(await validate(next), 200);
  assert.equal(await validate({ ...next, token: admission.token }), 403);
  assert.equal(await validate({ ...admission, token: next.token }), 403);
});

test(
  'a sliding lease and its reconnect credential outlive issuance and expire without renewals',
  { skip },
  async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
    const h = await harness(t);
    h.env.NATIVE_VOICE_STAGE = 'receive';
    const { body } = await h.join();
    // PostgreSQL uses its wall clock when checking the heartbeat deadline.
    // Fixture setup may have taken longer than one lease heartbeat.
    t.mock.timers.setTime(Math.ceil(performance.timeOrigin + performance.now()));
    const admission = await h.issue(body);
    const { leaseId } = admission;
    assert.ok(leaseId);
    const tunnel = await h.upgrade(admission);
    const heartbeat = async () => {
      t.mock.timers.tick(1_000);
      await until(async () => {
        const { rows } = await h.database.pool.query<{ valid_until: Date | null }>(
          'SELECT valid_until FROM native_voice_leases WHERE id = $1',
          [leaseId]
        );
        return rows[0]?.valid_until?.getTime() === Date.now() + 5_000;
      }, 'API heartbeat persisted');
    };
    const initialGrant = await h.sfu.verifier.verify(admission.token);
    let last = { token: admission.token, expiresAt: admission.expiresAt };
    for (let period = 0; period < 4; period += 1) {
      for (let second = 0; second < 20; second += 1) await heartbeat();
      const response = await h.renew({ ...body, leaseId });
      assert.equal(response.statusCode, 200, response.body);
      const renewed = checked(NativeVoiceRenewal, response.json<unknown>(), 'companion renewal');
      assert.equal(renewed.leaseId, leaseId);
      assert.equal(renewed.expiresAt, Date.now() + 60_000);
      assert.ok(renewed.expiresAt > last.expiresAt);
      assert.notEqual(renewed.token, last.token);
      const grant = await h.sfu.verifier.verify(renewed.token);
      assert.equal(grant.sub, admission.identity);
      assert.deepEqual(grant.video, initialGrant.video);
      assert.deepEqual(grant.attributes, initialGrant.attributes);
      assert.equal(await validate({ url: admission.url, token: renewed.token }), 200);
      assert.equal(tunnel.readyState, WebSocket.OPEN);
      last = renewed;
    }
    assert.ok(Date.now() > admission.expiresAt);
    const reconnected = await h.upgrade({ ...admission, token: last.token });
    assert.equal(reconnected.readyState, WebSocket.OPEN);
    assert.ok(h.sfu.participants.has(admission.identity));

    // Let the gate enforce the final application deadline independently of API cleanup.
    h.sfu.faults.remove = async (_identity, res, source) => {
      if (source === 'gate') return false;
      res.writeHead(503).end();
      return true;
    };
    while (Date.now() < last.expiresAt - 1_000) await heartbeat();
    assert.ok(h.sfu.participants.has(admission.identity));
    const closed = waitForClose(reconnected);
    t.mock.timers.tick(1_000);
    await closed;
    await until(
      () => h.sfu.attempts.some(({ source, identity }) => source === 'gate' && identity === admission.identity),
      'the gate removes the companion at its last renewal deadline'
    );
    assert.equal(h.sfu.participants.has(admission.identity), false);
    assert.equal((await h.renew({ ...body, leaseId })).statusCode, 409);
    assert.equal(await validate({ ...admission, token: last.token }), 403);
  }
);

test('renewal authenticates the exact session, room, peer, generation, and lease', { skip }, async (t) => {
  const h = await harness(t);
  h.env.NATIVE_VOICE_STAGE = 'receive';
  const { body } = await h.join();
  const { leaseId } = await h.issue(body);
  assert.ok(leaseId);
  const input = { ...body, leaseId };
  const secondLogin = await h.signIn('native-user', 'login');
  assert.equal((await h.renew(input, null)).statusCode, 401);
  assert.equal((await h.renew(input, secondLogin.cookie)).statusCode, 409);
  assert.equal((await h.renew(input, h.owner.cookie)).statusCode, 409);
  for (const patch of [
    { leaseId: '00000000-0000-4000-8000-000000000000' },
    { roomId: OTHER_ROOM },
    { peerId: 'other-peer' },
    { generation: '0'.repeat(32) },
    { sessionToken: 'x'.repeat(32) }
  ])
    assert.equal((await h.renew({ ...input, ...patch })).statusCode, 409);
  assert.equal((await h.renew({ ...input, leaseId: 'bad-id' })).statusCode, 400);
  assert.equal((await h.renew(input)).statusCode, 200, 'a refused caller cannot change the real lease');
});

for (const [reason, invalidate] of [
  [
    'its durable gate credential has been revoked',
    'UPDATE livekit_gate_credentials SET revoked_at=clock_timestamp() WHERE id=$1'
  ],
  ['its heartbeat expired', "UPDATE native_voice_leases SET valid_until='epoch' WHERE id=$1"]
] as const) {
  test(`renewal cannot extend a lease when ${reason}`, { skip }, async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const h = await harness(t);
    h.env.NATIVE_VOICE_STAGE = 'receive';
    const { body } = await h.join();
    const admission = await h.issue(body);
    const { leaseId } = admission;
    assert.ok(leaseId);
    await h.database.pool.query(invalidate, [leaseId]);
    assert.equal((await h.renew({ ...body, leaseId })).statusCode, 409);
    assert.equal(await validate(admission), 403);
    const { rows } = await h.database.pool.query<{ expires_at: Date }>(
      'SELECT expires_at FROM native_voice_leases WHERE id=$1',
      [leaseId]
    );
    assert.equal(rows[0]?.expires_at.getTime(), admission.expiresAt);
  });
}

test('a renewal blocked on the PostgreSQL credential row cannot reopen an expired heartbeat', { skip }, async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const h = await harness(t);
  h.env.NATIVE_VOICE_STAGE = 'receive';
  const { body } = await h.join();
  const admission = await h.issue(body);
  const { leaseId } = admission;
  assert.ok(leaseId);
  assert.equal(await validate(admission), 200);

  const pool = h.database.pool;
  const deadlines = async () =>
    (
      await pool.query<{
        valid_until: Date;
        lease_expiry: Date;
        credential_expiry: Date;
        heartbeat_elapsed: boolean;
      }>(
        `SELECT l.valid_until, l.expires_at AS lease_expiry, c.expires_at AS credential_expiry,
            l.valid_until <= clock_timestamp() AS heartbeat_elapsed
     FROM native_voice_leases l JOIN livekit_gate_credentials c ON c.id = l.id::text
     WHERE l.id = $1`,
        [leaseId]
      )
    ).rows[0];
  const locker = await pool.connect();
  let renewal: ReturnType<typeof h.renew>;
  let previous: Awaited<ReturnType<typeof deadlines>>;
  try {
    await locker.query('BEGIN');
    await locker.query('SELECT id FROM livekit_gate_credentials WHERE id = $1 FOR UPDATE', [leaseId]);
    const {
      rows: [backend]
    } = await locker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    assert.ok(backend);
    await pool.query(
      "UPDATE native_voice_leases SET valid_until=clock_timestamp() + interval '2 seconds' WHERE id=$1",
      [leaseId]
    );
    previous = await deadlines();
    assert.equal(previous?.heartbeat_elapsed, false);
    renewal = h.renew({ ...body, leaseId });
    await until(async () => {
      const { rowCount } = await pool.query(
        'SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND $1 = ANY(pg_blocking_pids(pid))',
        [backend.pid]
      );
      return rowCount === 1;
    }, 'renewal is waiting for the credential row');
    assert.equal((await deadlines())?.heartbeat_elapsed, false);
    await until(async () => Boolean((await deadlines())?.heartbeat_elapsed), 'PostgreSQL heartbeat has elapsed');
    await until(async () => (await validate(admission)) === 403, 'the gate refuses the expired heartbeat');
  } finally {
    await locker.query('ROLLBACK');
    locker.release();
  }
  const response = await renewal;
  assert.equal(response.statusCode, 409, response.body);
  assert.deepEqual(await deadlines(), { ...previous, heartbeat_elapsed: true });
  assert.equal(await validate(admission), 403);
});

for (const reason of ['policy off', 'percentage lowered', 'allowlist removed', 'opt-out'] as const) {
  test(`renewal is refused after ${reason}`, { skip }, async (t) => {
    const h = await harness(t);
    h.env.NATIVE_VOICE_STAGE = 'receive';
    if (reason === 'percentage lowered') {
      h.env.NATIVE_VOICE_ACCOUNT_IDS = '';
      h.env.NATIVE_VOICE_DEFAULT_PERCENT = '100';
    }
    const { body, session } = await h.join(h.account.cookie, TARGET, true, reason === 'opt-out' ? 'off' : 'default');
    const admission = await h.issue(body);
    const { leaseId } = admission;
    assert.ok(leaseId);
    const policyChanged = reason === 'policy off' || reason === 'percentage lowered';
    const companion = policyChanged ? await h.upgrade(admission) : undefined;
    const closed = companion && waitForClose(companion);
    if (reason === 'policy off') h.env.NATIVE_VOICE_STAGE = 'off';
    if (reason === 'percentage lowered') h.env.NATIVE_VOICE_DEFAULT_PERCENT = '0';
    if (reason === 'allowlist removed') h.env.NATIVE_VOICE_ACCOUNT_IDS = '';
    const reply = await h.renew({ ...body, leaseId });
    assert.equal(reply.statusCode, 403, reply.body);
    assert.equal(
      reply.json<{ code: string }>().code,
      reason === 'policy off' ? 'native_voice_off' : 'native_voice_ineligible'
    );
    if (policyChanged) {
      const update = await waitForWsType(session.frames, 'room.native_voice.updated', undefined, 2_500);
      assert.deepEqual(update.payload, {
        roomId: body.roomId,
        version: 1,
        stage: 'off',
        generation: body.generation
      });
      await closed;
      await until(() => !h.sfu.participants.has(admission.identity), 'policy removes the live SFU companion');
    }
  });
}

for (const action of ['leave', 'kick', 'ban', 'expiry', 'heartbeat', 'replacement', 'disconnect'] as const) {
  test(
    `${action} cuts the active companion tunnel, revokes its credential and removes it at the SFU`,
    { skip },
    async (t) => {
      const h = await harness(t);
      h.env.NATIVE_VOICE_STAGE = 'receive';
      const { session, body } = await h.join();
      const admission = await h.issue(body);
      assert.ok(admission.leaseId);
      const companion = await h.upgrade(admission);
      const closed = waitForClose(companion);
      if (action === 'leave') sendWs(session.ws, 'room.leave', TARGET);
      else if (action === 'kick' || action === 'ban') {
        const result = await h.post(`/api/rooms/${TARGET.roomId}/${action}`, { peerId: TARGET.peerId }, h.owner.cookie);
        assert.equal(result.statusCode, action === 'kick' ? 200 : 201, result.body);
      } else if (action === 'expiry') {
        await h.database.pool.query("UPDATE native_voice_leases SET expires_at=now() - interval '1 second'");
      } else if (action === 'heartbeat') {
        await h.database.pool.query("UPDATE native_voice_leases SET valid_until=now() - interval '1 second'");
      } else if (action === 'replacement') {
        const replacement = await h.join();
        assert.notEqual(replacement.body.generation, body.generation);
      } else {
        session.ws.terminate();
      }
      await closed;
      await until(() => h.sfu.removed.includes(admission.identity), `${action} removes the SFU companion`);
      assert.equal(await validate(admission, '/rtc/v1/validate', true), 403);
      assert.notEqual((await h.renew({ ...body, leaseId: admission.leaseId })).statusCode, 200);
      await until(async () => {
        const { rows } = await h.database.pool.query<{ revoked_at: Date | null }>(
          'SELECT revoked_at FROM livekit_gate_credentials WHERE room_id=$1 AND peer_id=$2',
          [TARGET.roomId, admission.identity]
        );
        return Boolean(rows[0]?.revoked_at);
      }, 'the API independently revokes the durable credential');
    }
  );
}

test(
  'the gate cuts a live tunnel when its credential is revoked before the lease heartbeat expires',
  { skip },
  async (t) => {
    const h = await harness(t);
    h.env.NATIVE_VOICE_STAGE = 'receive';
    const { body } = await h.join();
    const admission = await h.issue(body);
    const companion = await h.upgrade(admission);
    const closed = waitForClose(companion);
    h.failApiDatabase();
    const {
      rows: [lease]
    } = await h.database.pool.query<{ valid_until: Date }>(
      'SELECT valid_until FROM native_voice_leases WHERE id = $1',
      [admission.leaseId]
    );
    assert.ok(lease);
    await h.database.pool.query('UPDATE livekit_gate_credentials SET revoked_at = clock_timestamp() WHERE id = $1', [
      admission.leaseId
    ]);

    await closed;
    await until(() => !h.sfu.participants.has(admission.identity), 'the gate removes the revoked companion');
    const [removal] = h.sfu.attempts;
    assert.equal(removal?.source, 'gate');
    assert.ok(removal.at < lease.valid_until.getTime(), 'credential refresh cuts the tunnel before heartbeat expiry');
  }
);

test(
  'the gate cuts off media and retries RoomService with both API and gate database paths down',
  { skip },
  async (t) => {
    const h = await harness(t);
    const { body } = await h.join();
    const admission = await h.issue(body);
    const { identity } = admission;
    const companion = await h.upgrade(admission);
    const closed = waitForClose(companion);
    companion.terminate();
    await closed;
    assert.ok(h.sfu.participants.has(identity), 'closing signaling leaves media membership on the SFU');

    h.sfu.faults.remove = async (target, res) => {
      if (target !== identity || h.sfu.attempts.length !== 1) return false;
      res.writeHead(502).end();
      return true;
    };
    h.failApiDatabase();
    const { rows } = await h.database.pool.query<{ valid_until: Date }>(
      'SELECT valid_until FROM native_voice_leases WHERE room_id = $1',
      [TARGET.roomId]
    );
    const heartbeatDeadline = rows[0]?.valid_until.getTime();
    assert.ok(heartbeatDeadline);
    await h.database.pool.end();

    await until(() => h.sfu.attempts.length > 0, 'the gate starts removal at the cached heartbeat deadline', 7_000);
    const first = h.sfu.attempts[0];
    assert.equal(first?.identity, identity);
    assert.ok(first.at <= heartbeatDeadline + 1_500);
    assert.ok(h.sfu.participants.has(identity), 'the first administration request failed');
    await until(() => !h.sfu.participants.has(identity), 'the gate retries and removes the participant', 5_000);
    const retry = h.sfu.attempts[1];
    assert.equal(retry?.identity, identity);
    assert.ok(retry.at - first.at >= 740, 'retry applies jittered backoff');
    assert.ok(retry.at <= heartbeatDeadline + 9_000);
  }
);

test('a replacement gate removes unverifiable companions with PostgreSQL unavailable', { skip }, async (t) => {
  const h = await harness(t);
  const { body } = await h.join();
  const admission = await h.issue(body);
  const companion = await h.upgrade(admission);
  const closed = waitForClose(companion);
  await until(() => h.sfu.participants.has(admission.identity), 'the companion joined the SFU');
  h.sfu.participants.set('ordinary-peer', admission.room);
  h.sfu.participants.set('foreign-peer#voice.opaque', 'foreign-room');
  h.failApiDatabase();
  await h.database.pool.end();

  const connections = new Set<net.Socket>();
  // Keep the TCP connection open without completing the PostgreSQL handshake.
  const unreachableDb = net.createServer((connection) => {
    connections.add(connection);
    connection.on('close', () => connections.delete(connection));
  });
  unreachableDb.listen(0, '127.0.0.1');
  await once(unreachableDb, 'listening');
  const address = unreachableDb.address();
  assert.ok(address && typeof address !== 'string');
  const databaseUrl = new URL(h.database.databaseUrl);
  databaseUrl.port = String(address.port);
  const pool = createDbPool({ databaseUrl: databaseUrl.href, logger: { error() {} } });
  t.after(async () => {
    const closed = new Promise<void>((resolve) => unreachableDb.close(() => resolve()));
    for (const connection of connections) connection.destroy();
    await pool.end();
    await closed;
  });
  const restartedAt = Date.now();
  await h.restartGate(pool);
  await closed;
  await until(() => !h.sfu.participants.has(admission.identity), 'the restarted gate removes the companion', 10_000);
  assert.ok(Date.now() - restartedAt <= 10_000);
  assert.ok(connections.size > 0, 'the new gate tried to contact PostgreSQL');
  assert.deepEqual(
    h.sfu.attempts.map(({ source, identity }) => [source, identity]),
    [['gate', admission.identity]]
  );
  assert.ok(h.sfu.participants.has('ordinary-peer'));
  assert.ok(h.sfu.participants.has('foreign-peer#voice.opaque'));
});

test('a replacement gate keeps verified companions under the heartbeat watchdog', { skip }, async (t) => {
  const h = await harness(t);
  const { body } = await h.join();
  const admission = await h.issue(body);
  await h.upgrade(admission);
  const port = await h.restartGate();
  const metrics = async () => (await fetch(`http://127.0.0.1:${port}/metrics`)).text();
  await until(
    async () => (await metrics()).includes('voice_room_livekit_gate_native_voice_watches 1'),
    'the gate watches the recovered lease'
  );
  assert.ok(h.sfu.participants.has(admission.identity));
  assert.deepEqual(h.sfu.attempts, []);
  h.failApiDatabase();
  await until(() => !h.sfu.participants.has(admission.identity), 'the recovered lease loses its heartbeat', 7_000);
});

test(
  'the API hands off retirement after one attempt and the gate recovers after a RoomService outage',
  { skip },
  async (t) => {
    const h = await harness(t);
    const { session, body } = await h.join();
    const admission = await h.issue(body);
    await h.upgrade(admission);
    let outage = true;
    h.sfu.faults.remove = async (_identity, response) => {
      if (outage) response.writeHead(502).end();
      return outage;
    };

    sendWs(session.ws, 'room.leave', TARGET);
    await until(
      () => {
        const attempts = h.sfu.attempts.filter(({ identity }) => identity === admission.identity);
        const first = attempts.find(({ source }) => source === 'api');
        return (
          first !== undefined &&
          Date.now() - first.at >= 10_000 &&
          attempts.filter(({ source }) => source === 'gate').length >= 4
        );
      },
      'the gate backs off across the sustained outage',
      15_000
    );
    const attempts = h.sfu.attempts.filter(({ identity }) => identity === admission.identity);
    assert.equal(attempts.filter(({ source }) => source === 'api').length, 1);
    assert.ok(h.sfu.participants.has(admission.identity));
    const replacement = await h.join();
    assert.equal((await h.admit(replacement.body)).json<{ code: string }>().code, 'native_voice_capacity');

    outage = false;
    await until(
      () => !h.sfu.participants.has(admission.identity),
      'the gate removes the companion after recovery',
      10_000
    );
    await until(
      async () => (await h.database.pool.query('SELECT id FROM native_voice_leases')).rowCount === 0,
      'the gate releases the slot after confirming absence',
      5_000
    );
    assert.equal(
      h.sfu.attempts.filter(({ identity, source }) => identity === admission.identity && source === 'api').length,
      1
    );
    assert.notEqual((await h.issue(replacement.body)).identity, admission.identity);
  }
);

test('an exhausted durable cleanup keeps its slot and is eligible on the next gate startup', { skip }, async (t) => {
  const h = await harness(t);
  const { body } = await h.join();
  const admission = await h.issue(body);
  h.sfu.participants.set(admission.identity, admission.room);
  h.sfu.faults.remove = async (_identity, response) => {
    response.writeHead(502).end();
    return true;
  };
  await h.database.pool.query("UPDATE native_voice_leases SET retired_at = now() - interval '3 minutes'");
  await until(async () => {
    const { rows } = await h.database.pool.query<{ cleanup_exhausted_at: Date | null }>(
      'SELECT cleanup_exhausted_at FROM native_voice_leases'
    );
    return Boolean(rows[0]?.cleanup_exhausted_at);
  }, 'the gate records that the final RoomService attempt failed');
  const url = new URL(admission.url);
  const metrics = await fetch(`http://${url.host}/metrics`).then((response) => response.text());
  assert.match(metrics, /voice_room_livekit_gate_native_voice_cleanup_exhausted_total 1\n/);
  assert.equal((await h.admit(body)).json<{ code: string }>().code, 'native_voice_capacity');
  assert.ok(h.sfu.participants.has(admission.identity));

  h.sfu.faults.remove = async () => false;
  await setTimeout(1_250);
  assert.deepEqual(
    h.sfu.attempts.map(({ source }) => source),
    ['gate']
  );
  await h.restartGate();
  await until(() => !h.sfu.participants.has(admission.identity), 'the restarted gate recovers the exhausted cleanup');
  await until(
    async () => (await h.database.pool.query('SELECT id FROM native_voice_leases')).rowCount === 0,
    'the gate releases the slot after confirming absence',
    12_000
  );
});

test('a delayed old removal cannot hit a replacement and a route 404 cannot release the slot', { skip }, async (t) => {
  const h = await harness(t);
  const { session, body } = await h.join();
  const previous = await h.issue(body);
  await h.upgrade(previous);
  const resume = Promise.withResolvers<void>();
  const timedOut = Promise.withResolvers<void>();
  let delayed = false;
  let misrouted = true;
  h.sfu.faults.remove = async (identity, res, source) => {
    if (identity !== previous.identity) return false;
    if (!delayed && source === 'api') {
      delayed = true;
      res.once('close', () => timedOut.resolve());
      await resume.promise;
      return false;
    }
    if (!misrouted) return false;
    res.writeHead(404, { 'content-type': 'application/json' }).end('{"code":"not_found","msg":"route not found"}');
    return true;
  };

  try {
    sendWs(session.ws, 'room.leave', TARGET);
    await Promise.race([timedOut.promise, setTimeout(5_000, false)]).then((result) =>
      assert.notEqual(result, false, 'the client must time out before the server applies the request')
    );
    const replacement = await h.join();
    const { rows } = await h.database.pool.query<{ retired_at: Date }>(
      'SELECT retired_at FROM native_voice_leases WHERE room_id = $1',
      [TARGET.roomId]
    );
    const retiredAt = rows[0]?.retired_at.getTime();
    assert.ok(retiredAt);
    await until(
      () => h.sfu.attempts.some(({ at, source }) => source === 'gate' && at >= retiredAt + 7_000),
      'a removal after the drain received a route 404',
      13_000
    );
    await setTimeout(250);
    assert.equal((await h.admit(replacement.body)).json<{ code: string }>().code, 'native_voice_capacity');

    misrouted = false;
    await until(
      async () => (await h.database.pool.query('SELECT id FROM native_voice_leases')).rowCount === 0,
      'a genuine RoomService response releases the retired slot',
      10_000
    );
    const next = await h.issue(replacement.body);
    assert.notEqual(previous.identity, next.identity);
    await h.upgrade(next);
    const completed = h.sfu.removed.filter((identity) => identity === previous.identity).length;
    resume.resolve();
    await until(
      () => h.sfu.removed.filter((identity) => identity === previous.identity).length > completed,
      'the server applies the original timed-out removal'
    );
    assert.ok(h.sfu.participants.has(next.identity), 'the late removal leaves the replacement joined');
    assert.equal(await validate(next), 200);
  } finally {
    resume.resolve();
  }
});

test('a RoomService cleanup spanning a heartbeat window leaves the other room authorized', { skip }, async (t) => {
  const h = await harness(t);
  const first = await h.join();
  const retiring = await h.issue(first.body);
  await h.upgrade(retiring);
  const second = await h.join(h.account.cookie, { ...TARGET, roomId: OTHER_ROOM });
  const healthy = await h.issue(second.body);
  const connection = await h.upgrade(healthy);
  h.sfu.faults.remove = async (identity, response, source) => {
    if (identity !== retiring.identity) return false;
    await setTimeout(2_800);
    if (source === 'api') {
      response.writeHead(502).end();
      return true;
    }
    return false;
  };
  let checks = 0;
  h.sfu.faults.get = async (identity) => {
    if (identity === retiring.identity) {
      checks += 1;
      await setTimeout(2_800);
    }
  };

  sendWs(first.session.ws, 'room.leave', TARGET);
  await until(
    () => h.sfu.attempts.some(({ identity, source }) => retiring.identity === identity && source === 'gate'),
    'gate cleanup begins'
  );
  const start = h.sfu.attempts.find(({ identity, source }) => retiring.identity === identity && source === 'gate')?.at;
  assert.ok(start);
  do {
    assert.equal(await validate(healthy), 200);
    assert.equal(connection.readyState, WebSocket.OPEN);
    await setTimeout(100);
  } while (Date.now() - start < 5_300);
  assert.ok(checks > 0, 'the cleanup was waiting for the absence check');
  assert.equal(await validate(healthy), 200);
  assert.ok(h.sfu.participants.has(healthy.identity));
});
