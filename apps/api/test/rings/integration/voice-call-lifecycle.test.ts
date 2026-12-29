import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { RoomServiceClient, TrackSource } from 'livekit-server-sdk';
import fixture from '../fixtures/private-call-handoff.cjs';
import test, { mock, type TestContext } from 'node:test';
import { Type } from 'typebox';
import { Me } from '@voiceroom/shared/contracts/account';
import { LiveKitAdmission } from '@voiceroom/shared/contracts/admission';
import { DirectHistoryPage, DirectThread } from '@voiceroom/shared/contracts/messages';
import { PrivacyResponse } from '@voiceroom/shared/contracts/privacy';
import {
  CallAnswer,
  CallBootstrap,
  CallDetails,
  CallMissedSeenAnswer,
  CallNotificationTarget,
  PrivateCallBootstrap,
  PrivateCallBrowser,
  PrivateCallMediaAdmission,
  PrivateCallMediaMapping,
  RingAnswer,
  type CallActionBody
} from '@voiceroom/shared/contracts/rings';
import { createApiRuntime } from '../../../src/app/api-runtime.ts';
import { createLiveKitAuthGateService } from '../../../src/domains/admission/livekit-auth-gate.service.ts';
import { createCredentialBoundaryService } from '../../../src/domains/admission/credential-boundary.service.ts';
import { createGateCredentialRepository } from '../../../src/domains/admission/gate-credential.repository.ts';
import { updateCallMessage } from '../../../src/domains/messaging/call-history.repository.ts';
import { createCallRingRepository, CALL_RETENTION_MS } from '../../../src/domains/rings/call-rings.repository.ts';
import { closeCall } from '../../../src/domains/rings/call-lifecycle.policy.ts';
import { readHistory } from '../../../src/domains/admin/metrics-history.repository.ts';
import { personKey } from '../../../src/domains/admin/metrics-activity.policy.ts';
import { createMetricsHistoryService } from '../../../src/domains/admin/metrics-history.service.ts';
import { DAY_MS } from '../../../src/domains/admin/metrics-calendar.policy.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { checked } from '../../helpers/checked.ts';
import { createLogger } from '../../../src/lib/logger.ts';
import { LOG_EVENTS } from '../../../src/lib/log-events.ts';
import { createTestDatabase } from '../../db-harness.ts';
import {
  acceptFirstFriendRequest,
  registerAccount,
  request,
  sendFriendRequest,
  socketDir
} from '../../fakes/server-process.ts';
import { joinVoiceRoom, openWs, sendRawWs, waitForWsType, type WsSession } from '../../ws-harness.ts';

const basePath = '/api/call-rings';
const grace = 30_000;
const gateSecret = 'call-test-secret-for-credential-signing';

test('confirmed acceptance is recorded before either seat connects and survives call-room cleanup', async (t) => {
  const { boot, pool, advance } = await setup(t);
  const api = await boot();
  const caller = await api.account('precise-caller');
  const callee = await api.account('precise-callee');
  await befriend(api, caller, callee);
  const started = (await start(api, caller, callee)).call;
  const acceptedAt = advance(5000);
  const accepted = await action(api, callee, started.id, 'accept');
  assert.equal(accepted.call.firstConnectedAt, null);
  const db = kyselyOn(pool);
  const ring = await db.selectFrom('room_rings').selectAll().where('id', '=', started.id).executeTakeFirstOrThrow();
  assert.equal(ring.first_accepted_at?.getTime(), acceptedAt);
  assert.equal(ring.first_accepted_side, 'recipient');
  const message = await callEntry(api, caller, callee, started.messageId);
  assert.equal(message.call.firstConnectedAt, null);
  assert.ok(!JSON.stringify(message.row).includes('callAcceptance'));

  const repository = createCallRingRepository(pool, () => acceptedAt + 1);
  const closed = await repository.update(started.id, null, (call, now) => ({
    call: closeCall(call, now, 'ended', callee.id),
    result: true
  }));
  assert.ok(closed);
  assert.equal(await repository.prune(closed.call, acceptedAt + 1 + CALL_RETENTION_MS), true);

  const legacyAt = acceptedAt + 6000;
  await db
    .insertInto('direct_messages')
    .values({
      id: randomUUID(),
      sender_id: callee.id,
      recipient_id: caller.id,
      body: 'Voice call',
      metadata: JSON.stringify({ kind: 'voice-call', call: { firstConnectedAt: legacyAt } }),
      created_at: new Date(legacyAt - 1000)
    })
    .execute();
  const history = await readHistory(db, new Date(legacyAt + 1));
  assert.deepEqual(
    history.actions
      .filter((event) => event.action === 'call_answered')
      .map(({ person, at }) => [person, at])
      .sort(),
    [
      [personKey('account', callee.id), acceptedAt],
      [personKey('account', caller.id), legacyAt]
    ].sort()
  );
  assert.equal(history.legacyCallDays.size, 1);
  const cutoff = new Date(legacyAt + 1);
  const later = new Date(legacyAt + 91 * DAY_MS);
  await createMetricsHistoryService({ pool }).scrubVoice(cutoff, later);
  const frozen = await db
    .selectFrom('metrics_meaningful_days')
    .select('day')
    .where((eb) => eb.and([eb('dau', '>=', 1), eb('account_dau', '>=', 1)]))
    .execute();
  assert.ok(frozen.length > 0);
  const remaining = await readHistory(db, later);
  assert.deepEqual(
    remaining.actions.filter((event) => event.action === 'call_answered').map(({ at }) => at),
    [legacyAt],
    'the exact timestamp is scrubbed without falling back to an approximation'
  );
});

async function setup(t: TestContext, envOverrides: Record<string, string> = {}) {
  const { pool, databaseUrl, cleanup } = await createTestDatabase(t);
  const logger = createLogger({ name: 'api' });
  const env = {
    NODE_ENV: 'test',
    VOICE_CALLS_ENABLED: 'true',
    RING_RATE_LIMIT: '0',
    AUTH_RATE_LIMIT: '0',
    LIVEKIT_INTERNAL_URL: 'ws://localhost:7880',
    LIVEKIT_GATE_PUBLIC_URL: 'wss://gate.example.test',
    LIVEKIT_API_KEY: 'call-test-key',
    LIVEKIT_API_SECRET: 'call-test-livekit-key-secret',
    LIVEKIT_GATE_SECRET: gateSecret,
    ...envOverrides
  };
  const evicted: { roomId: string; peerId: string }[] = [];
  const logs: string[] = [];
  let fakeRemoveFailures = 0;
  let removalHold: { started: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> } | null = null;
  let now = Date.now();
  let nextTimer = 0;
  const timers = new Map<number, { due: number; callback: () => void }>();
  const children: (() => Promise<void>)[] = [];
  t.after(async () => {
    for (const close of children.reverse()) await close();
    await cleanup();
  });
  const gate = createLiveKitAuthGateService({ pool, secret: gateSecret, superviseWidgets: false });
  async function boot(enabled = env.VOICE_CALLS_ENABLED) {
    const { dir, socketPath } = socketDir('call-lifecycle-');
    const sockets: WsSession[] = [];
    const runtimeEnv: NodeJS.ProcessEnv = { ...env, VOICE_CALLS_ENABLED: enabled };
    const runtime = createApiRuntime({
      env: runtimeEnv,
      callLiveKitAdmin: {
        async removeCallParticipant(roomId, peerId) {
          if (removalHold) {
            removalHold.started.resolve();
            await removalHold.release.promise;
          }
          if (fakeRemoveFailures > 0) {
            fakeRemoveFailures -= 1;
            throw new Error('Temporary LiveKit admin failure');
          }
          evicted.push({ roomId, peerId });
        }
      }
    });
    runtime.services.connect({ databaseUrl, logger });
    const server = runtime.createServer({
      logger: createLogger({
        env: { LOG_LEVEL: 'info' },
        destination: { write: (line) => logs.push(line) }
      }),
      realtimeNow: () => now,
      realtimeReconnectLeaseMs: grace,
      realtimeSetTimeout(callback, delay) {
        const id = ++nextTimer;
        timers.set(id, { due: now + delay, callback });
        return id;
      },
      realtimeClearTimeout(timer) {
        if (typeof timer === 'number') timers.delete(timer);
      }
    });
    let stopped = false;
    const close = async () => {
      if (stopped) return;
      stopped = true;
      for (const socket of sockets) socket.ws.terminate();
      await server.app.close();
      timers.clear();
      await runtime.closeStores(logger);
      await fs.rm(dir, { force: true, recursive: true });
    };
    children.push(close);
    await new Promise<void>((resolve, reject) =>
      server.listen(socketPath, (error?: Error) => {
        if (error) reject(error);
        else resolve();
      })
    );
    return {
      close,
      socketPath,
      enablePrivate() {
        runtimeEnv.NATIVE_VOICE_PRIVATE_CALL_V1 = '1';
        runtimeEnv.NATIVE_VOICE_STAGE = 'receive';
      },
      async socket(cookie: string, desktop = false) {
        const socket = openWs(socketPath, {
          cookie,
          ...(desktop && {
            headers: {
              'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) VoiceRoomDesktop/9.9.9 Electron/41.0.0'
            }
          })
        });
        sockets.push(socket);
        await socket.ready;
        return socket;
      },
      async account(login: string) {
        const cookie = await registerAccount(socketPath, login);
        const { user } = (await request(socketPath, { pathname: '/api/auth/me', cookie }, Me)).body;
        assert.ok(user);
        return { cookie, id: user.id, login };
      }
    };
  }
  function advance(ms: number) {
    now += ms;
    for (const [id, timer] of timers) {
      if (timer.due <= now) {
        timers.delete(id);
        timer.callback();
      }
    }
    return now;
  }
  return {
    pool,
    boot,
    evicted,
    logs,
    gate,
    advance,
    failRemoval: (attempts: number) => {
      fakeRemoveFailures = attempts;
    },
    holdRemoval() {
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      removalHold = { started, release };
      const unblock = () => {
        removalHold = null;
        release.resolve();
      };
      t.after(unblock);
      return { started: started.promise, unblock };
    }
  };
}

type Account = { id: string; cookie: string; login: string };
type Running = Awaited<ReturnType<Awaited<ReturnType<typeof setup>>['boot']>>;

async function befriend(api: Running, a: Account, b: Account) {
  await sendFriendRequest(api.socketPath, a.cookie, b.login);
  await acceptFirstFriendRequest(api.socketPath, b.cookie);
}

async function start(api: Running, a: Account, b: Account, clientRequestId = randomUUID()) {
  return (
    await request(
      api.socketPath,
      {
        method: 'POST',
        pathname: basePath,
        cookie: a.cookie,
        body: { peerUserId: b.id, clientRequestId }
      },
      CallAnswer
    )
  ).body;
}

async function action(
  api: Running,
  a: Account,
  id: string,
  command: CallActionBody['action'],
  expectedAttempt = 1,
  seatToken?: string,
  expectedRevision?: number
) {
  return (
    await request(
      api.socketPath,
      {
        method: 'POST',
        pathname: `${basePath}/${id}/actions`,
        cookie: a.cookie,
        body: { action: command, expectedAttempt, clientRequestId: randomUUID(), seatToken, expectedRevision }
      },
      CallAnswer
    )
  ).body;
}

async function details(api: Running, a: Account, id: string) {
  return (await request(api.socketPath, { pathname: `${basePath}/${id}`, cookie: a.cookie }, CallDetails)).body.call;
}

async function callEntry(api: Running, viewer: Account, peer: Account, messageId: string) {
  const { body } = await request(
    api.socketPath,
    {
      pathname: `/api/dm/${peer.id}/history?mode=around&messageId=${messageId}`,
      cookie: viewer.cookie
    },
    DirectHistoryPage
  );
  const row = body.messages.find(({ id }) => id === messageId);
  assert.ok(row && row.metadata?.kind === 'voice-call');
  return { row, call: row.metadata.call };
}

async function missedCounts(api: Running, account: Account) {
  return (await request(api.socketPath, { pathname: basePath, cookie: account.cookie }, CallBootstrap)).body.missed;
}

async function setCallAudience(api: Running, account: Account, callsFrom: 'everyone' | 'friends') {
  const { status } = await request(
    api.socketPath,
    {
      method: 'PUT',
      pathname: '/api/privacy',
      cookie: account.cookie,
      body: { messagesFrom: 'everyone', callsFrom }
    },
    PrivacyResponse
  );
  assert.equal(status, 200);
}

async function enter(socket: WsSession, answer: CallAnswer) {
  const { call, voiceAdmission } = answer;
  assert.ok(voiceAdmission);
  const id = randomUUID();
  sendRawWs(socket.ws, {
    id,
    type: 'call.voice.join',
    payload: { callId: call.id, seatToken: voiceAdmission.seatToken }
  });
  const frame = await waitForWsType(socket.frames, 'room.snapshot', (frame) => frame.id === id);
  assert.equal(frame.payload.roomId, voiceAdmission.roomId);
  assert.deepEqual(frame.payload.recentMessages, []);
  return voiceAdmission;
}

function state(socket: WsSession, id: string, phase: CallAnswer['call']['phase'], afterRevision = 0) {
  return waitForWsType(
    socket.frames,
    'call.state',
    ({ payload }) => payload.call.id === id && payload.call.phase === phase && payload.call.revision > afterRevision
  );
}

async function issue(api: Running, account: Account, id: string, seatToken: string) {
  return (
    await request(
      api.socketPath,
      {
        method: 'POST',
        pathname: `${basePath}/${id}/livekit-token`,
        cookie: account.cookie,
        body: { seatToken, e2ee: 1 }
      },
      LiveKitAdmission
    )
  ).body;
}

const TokenGrant = Type.Object({ video: Type.Object({ canUpdateOwnMetadata: Type.Optional(Type.Boolean()) }) });

/** Whether a LiveKit JWT lets its participant update its own attributes (the call E2EE handshake). */
function canUpdateAttributes(jwt: string): boolean {
  const payload: unknown = JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8'));
  return checked(TokenGrant, payload, 'the call token').video.canUpdateOwnMetadata ?? false;
}

async function until(check: () => boolean | Promise<boolean>, message: string) {
  const deadline = Date.now() + 5_000;
  while (!(await check())) {
    assert.ok(Date.now() < deadline, message);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function promptly<T>(result: Promise<T>): Promise<T> {
  const timeout = Promise.withResolvers<never>();
  const timer = setTimeout(() => timeout.reject(new Error('Operation stalled behind LiveKit removal')), 4_000);
  try {
    return await Promise.race([result, timeout.promise]);
  } finally {
    clearTimeout(timer);
  }
}

const micRecovery = {
  heard: [],
  rttMs: 40,
  jitterBufferMs: 30,
  uplink: { packets: 150, lost: 0 },
  transport: 'udp',
  mic: { expectedMs: 3_000, deliveredMs: 2_000, contextMs: 3_000, reopens: 1, replacements: 0 }
};

test('a fresh private bootstrap distinguishes ordinary encrypted admission from an uncertain private owner', async (t) => {
  const lab = await setup(t),
    api = await lab.boot();
  const [a, b] = await Promise.all([api.account('privacy-a'), api.account('privacy-b')]);
  await befriend(api, a, b);
  const aWs = await api.socket(a.cookie, true),
    bWs = await api.socket(b.cookie);
  const opened = await start(api, a, b),
    aSeat = await enter(aWs, opened),
    accepted = await action(api, b, opened.call.id, 'accept');
  await enter(bWs, accepted);
  const pathname = `${basePath}/${opened.call.id}/native-voice`,
    body = { seatToken: aSeat.seatToken, e2ee: 1, operationId: randomUUID() };
  const privateToken = () => request(api.socketPath, { method: 'POST', pathname, cookie: a.cookie, body });
  const off = await privateToken();
  assert.equal(off.status, 403);
  assert.equal(off.body.code, 'native_voice_off');
  await issue(api, a, opened.call.id, aSeat.seatToken);
  api.enablePrivate();
  const legacy = await privateToken();
  assert.equal(legacy.status, 403);
  assert.equal(legacy.body.code, 'native_voice_ineligible');
});
async function physicalCall(t: TestContext) {
  const desktop = process.env.VR_VOICE_TEST_PRIVATE_DESKTOP,
    executable = process.env.VR_VOICE_TEST_LIVEKIT;
  assert.ok(desktop && executable);
  const apiKey = 'private-fixture-key',
    apiSecret = 'private-fixture-secret-must-be-at-least-32-bytes';
  const sfuPort = 19781,
    gatePort = 19784;
  const sfuOrigin = `http://127.0.0.1:${sfuPort}`,
    gateUrl = `ws://127.0.0.1:${gatePort}`;
  assert.equal(
    execFileSync(executable, ['--version'], { encoding: 'utf8' }).trim(),
    'livekit-server version 1.13.11-vr.1'
  );
  assert.equal(
    await fetch(sfuOrigin).then(
      () => true,
      () => false
    ),
    false
  );
  const cfg = [
    'port: ' + String(sfuPort),
    'rtc:',
    '  tcp_port: 19782',
    '  udp_port: 19783',
    '  use_external_ip: false',
    '  enable_loopback_candidate: true',
    'keys:',
    `  ${apiKey}: ${apiSecret}`
  ].join('\n');
  const server = spawn(executable, ['--config-body', cfg, '--node-ip', '127.0.0.1', '--bind', '127.0.0.1'], {
    stdio: 'ignore',
    windowsHide: true
  });
  const stopped = new Promise<void>((resolve) => server.once('close', () => resolve()));
  t.after(async () => {
    server.kill();
    await stopped;
  });
  await until(async () => {
    assert.equal(server.exitCode, null);
    return fetch(sfuOrigin).then(
      (r) => r.ok,
      () => false
    );
  }, 'pinned SFU ready');
  const lab = await setup(t, {
    NATIVE_VOICE_MIXED_V1: '1',
    LIVEKIT_INTERNAL_URL: sfuOrigin.replace('http:', 'ws:'),
    LIVEKIT_GATE_PUBLIC_URL: gateUrl,
    LIVEKIT_API_KEY: apiKey,
    LIVEKIT_API_SECRET: apiSecret
  });
  const gate = createLiveKitAuthGateService({
    pool: lab.pool,
    secret: gateSecret,
    apiKey,
    apiSecret,
    superviseWidgets: false,
    upstreamUrl: `ws://127.0.0.1:${sfuPort}`
  });
  const gateServer = gate.createServer();
  await new Promise<void>((resolve, reject) => {
    gateServer.once('error', reject);
    gateServer.listen(gatePort, '127.0.0.1', resolve);
  });
  t.after(async () => {
    await gate.stop();
    gateServer.close();
  });
  const api = await lab.boot();
  return { desktop, api, sfuOrigin, apiKey, apiSecret };
}
test(
  'authenticated private microphone rotates to a fresh encrypted browser seat in the same live call',
  {
    skip: !process.env.VR_VOICE_TEST_PRIVATE_DESKTOP || !process.env.VR_VOICE_TEST_LIVEKIT,
    timeout: 120_000
  },
  async (t) => {
    const { desktop, api, sfuOrigin, apiKey, apiSecret } = await physicalCall(t);
    const [a, b] = await Promise.all([api.account('private-a'), api.account('private-b')]);
    api.enablePrivate();
    await befriend(api, a, b);
    const [aWs, bWs] = await Promise.all([api.socket(a.cookie, true), api.socket(b.cookie)]);
    const opened = await start(api, a, b),
      oldSeat = await enter(aWs, opened);
    const accepted = await action(api, b, opened.call.id, 'accept'),
      remoteSeat = await enter(bWs, accepted);
    const callId = opened.call.id;
    const other = await issue(api, b, callId, remoteSeat.seatToken);
    const endpoint = `${basePath}/${callId}/native-voice`,
      operation = { seatToken: oldSeat.seatToken, e2ee: 1, optIn: true, mixed: 1, operationId: randomUUID() };
    const response = await request(api.socketPath, {
      method: 'POST',
      pathname: endpoint,
      cookie: a.cookie,
      body: operation
    });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const managed = checked(PrivateCallBootstrap, response.body, 'private bootstrap');
    assert.deepEqual(
      { local: managed.identity, remote: managed.peer },
      { local: oldSeat.peerId, remote: remoteSeat.peerId }
    );
    const browser = await fixture.browsers(t);
    const remote = await browser(
      { callId, peer: oldSeat.peerId, url: other.url, token: other.token, initiator: false },
      true
    );
    const before = await remote.sid();
    const native = await fixture.native(t, desktop, managed);
    const actionBody = { seatToken: oldSeat.seatToken, e2ee: 1, generation: managed.generation };
    const activated = await request(api.socketPath, {
      method: 'POST',
      pathname: endpoint + '/activate',
      cookie: a.cookie,
      body: actionBody
    });
    assert.equal(activated.status, 200, JSON.stringify(activated.body));
    const incompatible = await request(api.socketPath, {
      method: 'POST',
      pathname: endpoint + '/media',
      cookie: a.cookie,
      body: { ...actionBody, operationId: randomUUID(), sources: ['camera'] }
    });
    assert.equal(incompatible.status, 409);
    assert.equal(incompatible.body.code, 'private_media_ineligible');
    await until(
      async () => Boolean(native.code() && JSON.stringify(native.code()) === JSON.stringify(await remote.code())),
      'native and original browser share four emoji'
    );
    await native.tone();
    await until(
      () => remote.decoded(oldSeat.peerId, 400),
      'original encrypted receiver decodes the native fixture'
    ).catch(async (error: unknown) => {
      t.diagnostic(JSON.stringify(await remote.info()));
      throw error;
    });
    const firstCode = await remote.code();
    const fallback = await request(
      api.socketPath,
      { method: 'POST', pathname: endpoint + '/browser', cookie: a.cookie, body: actionBody },
      PrivateCallBrowser
    );
    assert.equal(fallback.status, 200);
    const next = await enter(aWs, { ...opened, voiceAdmission: fallback.body.voiceAdmission });
    assert.notEqual(next.peerId, oldSeat.peerId);
    const observed = await waitForWsType(
      bWs.frames,
      'room.peer.joined',
      (frame) => frame.payload.peer.id === next.peerId
    );
    await remote.roster(observed.payload.peer.id);
    const admin = new RoomServiceClient(sfuOrigin, apiKey, apiSecret);
    assert.ok(!(await admin.listParticipants(managed.room)).some((p) => p.identity === oldSeat.peerId));
    const token = await issue(api, a, callId, next.seatToken);
    const encrypted = await browser(
      { callId, peer: remoteSeat.peerId, url: token.url, token: token.token, initiator: true },
      false
    );
    await until(async () => {
      const code = await encrypted.code();
      return Boolean(
        code &&
        JSON.stringify(code) !== JSON.stringify(firstCode) &&
        JSON.stringify(code) === JSON.stringify(await remote.code())
      );
    }, 'replacement and original browser rekey');
    await encrypted.tone(760);
    await until(() => remote.decoded(next.peerId, 760), 'original recipient decodes replacement 760 Hz tone');
    assert.equal(await remote.sid(), before);
    await native.close();
  }
);
test(
  'two authenticated private helpers hear each other and rotate their own seats to encrypted Chromium',
  {
    skip: !process.env.VR_VOICE_TEST_PRIVATE_DESKTOP || !process.env.VR_VOICE_TEST_LIVEKIT,
    timeout: 120_000
  },
  async (t) => {
    const { desktop, api, sfuOrigin, apiKey, apiSecret } = await physicalCall(t);
    const [a, b] = await Promise.all([api.account('dual-alice'), api.account('dual-bob')]);
    api.enablePrivate();
    await befriend(api, a, b);
    const [aWs, bWs] = await Promise.all([api.socket(a.cookie, true), api.socket(b.cookie, true)]);
    const opened = await start(api, a, b),
      aSeat = await enter(aWs, opened),
      callId = opened.call.id;
    const endpoint = `${basePath}/${callId}/native-voice`;
    const send = (cookie: string, path: string, body: object) =>
      request(api.socketPath, { method: 'POST', pathname: endpoint + path, cookie, body });
    const firstOp = { seatToken: aSeat.seatToken, e2ee: 1, optIn: true, mixed: 1, operationId: randomUUID() };
    const waiting = await send(a.cookie, '', firstOp);
    assert.equal(waiting.status, 403);
    assert.equal(waiting.body.code, 'native_voice_ineligible');
    const accepted = await action(api, b, callId, 'accept'),
      bSeat = await enter(bWs, accepted);
    const secondOp = { ...firstOp, seatToken: bSeat.seatToken, operationId: randomUUID() };
    const [ga, gb] = await Promise.all([send(a.cookie, '', firstOp), send(b.cookie, '', secondOp)]);
    const aa = checked(PrivateCallBootstrap, ga.body, 'Alice native'),
      bb = checked(PrivateCallBootstrap, gb.body, 'Bob native');
    assert.equal(aa.identity, bb.peer);
    assert.equal(bb.identity, aa.peer);
    assert.notEqual(aa.generation, bb.generation);
    const [na, nb] = await Promise.all([
      fixture.native(t, desktop, aa, 'initiator'),
      fixture.native(t, desktop, bb, 'responder')
    ]);
    const aBound = { seatToken: aSeat.seatToken, e2ee: 1, generation: aa.generation },
      bBound = { seatToken: bSeat.seatToken, e2ee: 1, generation: bb.generation };
    const grants = await Promise.all([send(a.cookie, '/activate', aBound), send(b.cookie, '/activate', bBound)]);
    assert.deepEqual(
      grants.map((r) => r.status),
      [200, 200]
    );
    await until(
      () => Boolean(na.code() && JSON.stringify(na.code()) === JSON.stringify(nb.code())),
      'native-native matching key'
    );
    const old = JSON.stringify(na.code());
    await Promise.all([na.tone(), nb.tone()]);
    await until(() => Boolean(na.remoteTrack() && nb.remoteTrack()), 'both encrypted native publications');
    await Promise.all([na.listen(na.remoteTrack()), nb.listen(nb.remoteTrack())]);
    await until(
      () => na.blocks() > 15 && nb.blocks() > 15,
      'both native helpers decoded the other synthetic microphone'
    );

    const aMedia = { ...aBound, operationId: randomUUID(), sources: ['camera', 'screen_share', 'screen_share_audio'] };
    const bMedia = { ...bBound, operationId: randomUUID(), sources: [] };
    assert.equal((await send(b.cookie, '/media', { ...bMedia, sources: ['microphone'] })).status, 400);
    assert.equal(
      (await send(b.cookie, '/media', { ...bMedia, sources: ['screen_share_audio'] })).body.code,
      'private_media_sources'
    );
    const issued = await send(a.cookie, '/media', aMedia);
    assert.equal(issued.status, 200, JSON.stringify(issued.body));
    const camera = checked(PrivateCallMediaAdmission, issued.body, 'camera media lease');
    assert.match(camera.identity, new RegExp('^' + aSeat.peerId + '#media\\.[a-f0-9]{32}$'));
    assert.equal(camera.remoteGeneration, bb.generation);
    assert.deepEqual((await send(a.cookie, '/media', aMedia)).body, issued.body, 'lost response can be replayed');
    assert.equal((await send(a.cookie, '/media', { ...aMedia, sources: ['camera'] })).status, 409);
    const view = checked(
      PrivateCallMediaAdmission,
      (await send(b.cookie, '/media', bMedia)).body,
      'viewer media lease'
    );
    assert.equal(view.remoteGeneration, aa.generation);
    const browser = await fixture.browsers(t);
    const admin = new RoomServiceClient(sfuOrigin, apiKey, apiSecret);
    const [closeCamera, closeView] = await Promise.all([browser.media(camera), browser.media(view)]);
    const permissions = async (identity: string) => (await admin.getParticipant(aa.room, identity)).permission;
    assert.equal((await permissions(camera.identity))?.canPublish, false);
    assert.equal((await permissions(view.identity))?.canPublish, false);
    const aChild = { ...aBound, mediaLeaseId: camera.mediaLeaseId };
    const bChild = { ...bBound, mediaLeaseId: view.mediaLeaseId };
    const mapping = async () =>
      checked(PrivateCallMediaMapping, (await send(b.cookie, '/media/mapping', bBound)).body, 'remote media mapping')
        .remote;
    assert.equal(await mapping(), null, 'a read-only bootstrap does not map a publisher');
    assert.equal(
      (await send(b.cookie, '/media/activate', { ...bChild, mediaLeaseId: camera.mediaLeaseId })).status,
      409
    );
    assert.equal((await send(a.cookie, '/media/activate', aChild)).status, 200);
    assert.equal((await send(b.cookie, '/media/activate', bChild)).status, 200);
    const rights = await permissions(camera.identity);
    assert.equal(rights?.canUpdateMetadata, false);
    assert.equal(rights?.canPublishData, false);
    assert.deepEqual(rights?.canPublishSources, [
      TrackSource.CAMERA,
      TrackSource.SCREEN_SHARE,
      TrackSource.SCREEN_SHARE_AUDIO
    ]);
    assert.equal((await permissions(view.identity))?.canPublish, false);
    const mapped = await mapping();
    assert.ok(mapped);
    assert.deepEqual(mapped, {
      identity: camera.identity,
      mediaLeaseId: camera.mediaLeaseId,
      sources: camera.sources,
      expiresAt: mapped.expiresAt,
      generation: aa.generation,
      remoteGeneration: bb.generation
    });
    const validate = new URL(camera.url);
    validate.protocol = 'http:';
    validate.pathname = '/rtc/validate';
    validate.searchParams.set('access_token', camera.token);
    assert.equal((await fetch(validate)).status, 403, 'the read-only signaling grant is one-shot');
    assert.equal((await send(a.cookie, '/media/retire', aChild)).status, 200);
    assert.equal(await mapping(), null);
    assert.equal((await send(a.cookie, '/media', aMedia)).body.code, 'private_media_stale');
    await closeCamera();

    assert.equal((await send(b.cookie, '/browser', { ...bBound, generation: aa.generation })).status, 404);
    const fall = async (cookie: string, bound: typeof aBound) => {
      const res = await send(cookie, '/browser', bound);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return checked(PrivateCallBrowser, res.body, 'rotated browser seat');
    };
    const fa = await fall(a.cookie, aBound),
      newA = await enter(aWs, { ...opened, voiceAdmission: fa.voiceAdmission });
    await waitForWsType(bWs.frames, 'room.peer.joined', (frame) => frame.payload.peer.id === newA.peerId);
    assert.equal(await mapping(), null);
    assert.equal((await send(b.cookie, '/media/renew', bChild)).status, 409);
    assert.ok(!(await admin.listParticipants(aa.room)).some((p) => p.identity === view.identity));
    await closeView();
    const ta = await issue(api, a, callId, newA.seatToken);
    const ac = await browser({ callId, peer: bSeat.peerId, url: ta.url, token: ta.token, initiator: true }, false);
    const aSid = await ac.sid();
    assert.notEqual((await send(b.cookie, '/activate', bBound)).status, 200);
    const fb = await fall(b.cookie, bBound),
      newB = await enter(bWs, { ...accepted, voiceAdmission: fb.voiceAdmission });
    const observed = await waitForWsType(
      aWs.frames,
      'room.peer.joined',
      (frame) => frame.payload.peer.id === newB.peerId
    );
    await ac.roster(observed.payload.peer.id);
    const tb = await issue(api, b, callId, newB.seatToken);
    const bc = await browser({ callId, peer: newA.peerId, url: tb.url, token: tb.token, initiator: false }, false);
    await until(async () => {
      const code = await ac.code();
      return Boolean(code && JSON.stringify(code) !== old && JSON.stringify(code) === JSON.stringify(await bc.code()));
    }, 'new encrypted browser key agreed');
    await Promise.all([ac.tone(760), bc.tone(620)]);
    await until(
      async () => (await ac.decoded(newB.peerId, 620)) && (await bc.decoded(newA.peerId, 760)),
      'both browsers decode new source tones'
    );
    assert.equal(await ac.sid(), aSid);
    assert.deepEqual(
      (await admin.listParticipants(aa.room)).map((p) => p.identity).sort(),
      [newA.peerId, newB.peerId].sort()
    );
    await Promise.all([na.close(), nb.close()]);
  }
);
// VR_PRIVATE_ADMITTED_ELECTRON opts into real packaged media on the pinned local SFU.
// Set VR_VOICE_TEST_PRIVATE_DESKTOP, VR_VOICE_TEST_LIVEKIT and a receive-test
// VR_VOICE_TEST_PRIVATE_HELPER. An optional VR_PRIVATE_TEST_ASAR selects a built archive.
test(
  'authenticated private admission drives the packaged camera while both native microphones keep their seats',
  {
    skip:
      !process.env.VR_PRIVATE_ADMITTED_ELECTRON ||
      !process.env.VR_VOICE_TEST_PRIVATE_DESKTOP ||
      !process.env.VR_VOICE_TEST_PRIVATE_HELPER ||
      !process.env.VR_VOICE_TEST_LIVEKIT,
    timeout: 120_000
  },
  async (t) => {
    const { desktop, api, sfuOrigin, apiKey, apiSecret } = await physicalCall(t);
    const [a, b] = await Promise.all([api.account('packaged-a'), api.account('packaged-b')]);
    api.enablePrivate();
    await befriend(api, a, b);
    const [aWs, bWs] = await Promise.all([api.socket(a.cookie, true), api.socket(b.cookie, true)]);
    const opened = await start(api, a, b);
    const aSeat = await enter(aWs, opened);
    const accepted = await action(api, b, opened.call.id, 'accept');
    const bSeat = await enter(bWs, accepted);
    const seats = [
      [a, aSeat],
      [b, bSeat]
    ] as const;
    const owners = await Promise.all(
      seats.map(async ([account, seat]) => {
        const result = await request(
          api.socketPath,
          {
            method: 'POST',
            pathname: basePath + '/' + opened.call.id + '/native-voice',
            body: { seatToken: seat.seatToken, operationId: randomUUID(), e2ee: 1, optIn: true, mixed: 1 },
            cookie: account.cookie
          },
          PrivateCallBootstrap
        );
        assert.equal(result.status, 200);
        return { cookie: account.cookie, seatToken: seat.seatToken, grant: result.body };
      })
    );
    await fixture.admittedElectron(t, desktop, { socketPath: api.socketPath, sfuOrigin, apiKey, apiSecret, owners });
  }
);
test('cross-dial coalesces, an accepting participant switches rooms, and late actions keep both seats', async (t) => {
  const lab = await setup(t);
  const api = await lab.boot();
  const [a, b, outsider] = await Promise.all([api.account('alice'), api.account('bob'), api.account('eve')]);
  await lab.pool.query("UPDATE users SET display_name = '' WHERE id = $1", [a.id]);
  await befriend(api, a, b);
  const [aWs, bWs, outsiderWs] = await Promise.all([
    api.socket(a.cookie),
    api.socket(b.cookie),
    api.socket(outsider.cookie)
  ]);
  await lab.pool.query("INSERT INTO rooms(id,name) VALUES('ordinary','Team')");
  const watcher = await api.socket(outsider.cookie);
  await joinVoiceRoom(watcher, {
    roomId: 'ordinary',
    peerId: 'watcher-peer',
    sessionToken: 'a'.repeat(32),
    name: 'Watcher'
  });
  await joinVoiceRoom(bWs, { roomId: 'ordinary', peerId: 'bob-peer', sessionToken: 'b'.repeat(32), name: 'Bob' });

  const requestId = randomUUID();
  const outgoing = await start(api, a, b, requestId);
  const { id, startedAt } = outgoing.call;
  const aSeat = await enter(aWs, outgoing);
  assert.equal(outgoing.disposition, 'start');
  assert.equal(outgoing.call.caller.displayName, a.login);
  assert.equal(outgoing.call.recipient.displayName, b.login);
  assert.equal(outgoing.call.ringingExpiresAt, startedAt + 45_000);
  const incoming = await waitForWsType(bWs.frames, 'call.incoming');
  assert.equal(incoming.payload.callId, id);
  assert.equal(incoming.payload.fromUser.displayName, a.login);
  assert.equal((await start(api, a, b, requestId)).disposition, 'open');
  const accepted = await start(api, b, a);
  assert.equal(accepted.disposition, 'accept');
  assert.equal(accepted.call.id, id);
  const bSeat = await enter(bWs, accepted);
  await waitForWsType(watcher.frames, 'room.peer.left', ({ payload }) => payload.peerId === 'bob-peer');
  const connected = (await state(aWs, id, 'connected')).payload.call;
  assert.equal(connected.firstConnectedAt, startedAt);
  const token = await issue(api, a, id, aSeat.seatToken);
  assert.equal((await lab.gate.authorize(new URL(token.url).search)).ok, true);
  assert.equal((await action(api, b, id, 'accept')).disposition, 'stale');
  assert.equal((await action(api, b, id, 'decline')).disposition, 'stale');
  assert.equal((await details(api, a, id)).phase, 'connected');

  assert.equal((await request(api.socketPath, { pathname: `${basePath}/${id}`, cookie: outsider.cookie })).status, 404);
  assert.equal(
    (
      await request(api.socketPath, {
        method: 'POST',
        pathname: `${basePath}/${id}/livekit-token`,
        cookie: outsider.cookie,
        body: { seatToken: aSeat.seatToken, e2ee: 1 }
      })
    ).status,
    404
  );
  sendRawWs(outsiderWs.ws, {
    id: 'third',
    type: 'call.voice.join',
    payload: { callId: id, seatToken: aSeat.seatToken }
  });
  assert.equal(
    (await waitForWsType(outsiderWs.frames, 'error', ({ id: requestId }) => requestId === 'third')).error.code,
    'call_not_found'
  );
  assert.equal(
    outsiderWs.frames.filter((frame) => frame.type === 'call.state' || frame.type === 'call.incoming').length,
    0
  );

  lab.advance(1_250);
  const left = await action(api, b, id, 'leave', 1, bSeat.seatToken);
  assert.equal(left.call.durationMs, 1_250);
  assert.equal(left.call.phase, 'alone');
  assert.equal(left.call.aloneDeadline, startedAt + 1_250 + 300_000);
  assert.equal((await action(api, b, id, 'leave', 1, bSeat.seatToken)).disposition, 'stale');
  const rejoined = await action(api, b, id, 'join');
  assert.equal(rejoined.disposition, 'resume');
  await enter(bWs, rejoined);
  await state(aWs, id, 'connected', left.call.revision);
  assert.equal((await action(api, b, id, 'leave', 1, bSeat.seatToken)).disposition, 'stale');
  assert.equal((await details(api, a, id)).phase, 'connected');
  const { rows } = await lab.pool.query<{ id: string }>('SELECT id FROM direct_messages');
  assert.equal(rows.length, 1);
  const thread = await request(api.socketPath, { pathname: `/api/dm/${b.id}`, cookie: a.cookie }, DirectThread);
  assert.equal(thread.body.messages[0]?.call?.callId, id);

  const active = await details(api, a, id);
  const moved = await action(api, a, id, 'join', 1, undefined, active.revision);
  assert.equal(moved.disposition, 'resume');
  const newTab = await api.socket(a.cookie);
  await enter(newTab, moved);
  assert.equal((await action(api, a, id, 'join', 1, undefined, active.revision)).disposition, 'stale');
  assert.equal((await action(api, a, id, 'leave', 1, aSeat.seatToken)).disposition, 'stale');
  assert.equal((await lab.gate.authorize(new URL(token.url).search)).ok, false);
  assert.equal((await details(api, a, id)).phase, 'connected');

  const [otherCall, ownCall] = await Promise.all([
    callEntry(api, b, a, active.messageId),
    callEntry(api, a, b, active.messageId)
  ]);
  assert.deepEqual(otherCall.call, ownCall.call);
  assert.equal(ownCall.row.author.userId, a.id);
  assert.equal(ownCall.row.recipientId, b.id);
  lab.advance(750);
  const resumed = await details(api, a, id);
  const ended = await action(api, a, id, 'leave', 1, moved.voiceAdmission?.seatToken, resumed.revision);
  assert.equal(ended.call.phase, 'alone');
  const bCurrent = await details(api, b, id);
  assert.equal(
    (await action(api, b, id, 'leave', 1, rejoined.voiceAdmission?.seatToken, bCurrent.revision)).call.phase,
    'closed'
  );
  const completed = await callEntry(api, b, a, active.messageId);
  assert.equal(completed.call.outcome, 'completed');
  assert.equal(completed.call.durationMs, 2_000);
  assert.equal(completed.row.createdAt, ownCall.row.createdAt);
  assert.equal(completed.row.editedAt, null);
});

test('two friends can ring the same account and a decline only closes its own attempt', async (t) => {
  const lab = await setup(t);
  const api = await lab.boot();
  const [a, b, c] = await Promise.all([api.account('alice'), api.account('bob'), api.account('carol')]);
  await befriend(api, a, b);
  await befriend(api, c, b);
  const [aWs, bWs, cWs] = await Promise.all([api.socket(a.cookie), api.socket(b.cookie), api.socket(c.cookie)]);
  const [first, second] = await Promise.all([start(api, a, b), start(api, c, b)]);
  const aSeat = await enter(aWs, first);
  await enter(cWs, second);
  const bootstrap = (await request(api.socketPath, { pathname: basePath, cookie: b.cookie }, CallBootstrap)).body;
  assert.deepEqual(
    new Set(bootstrap.incoming.map((incoming) => incoming.callId)),
    new Set([first.call.id, second.call.id])
  );
  const declined = await action(api, b, first.call.id, 'decline');
  assert.equal(declined.call.endReason, 'declined');
  assert.equal(declined.call.endedByUserId, b.id);
  assert.equal((await callEntry(api, b, a, first.call.messageId)).call.outcome, 'declined');
  assert.deepEqual(await missedCounts(api, b), []);
  assert.ok(lab.evicted.some(({ roomId, peerId }) => roomId === aSeat.roomId && peerId === aSeat.peerId));
  const accepted = await action(api, b, second.call.id, 'accept');
  await enter(bWs, accepted);
  await state(cWs, second.call.id, 'connected');
  assert.equal((await details(api, a, first.call.id)).phase, 'closed');
});

test('the sweeper expires at 45 seconds, re-ring resets both clocks, and five minutes evicts only that call', async (t) => {
  const lab = await setup(t);
  const api = await lab.boot();
  const [a, b] = await Promise.all([api.account('alice'), api.account('bob')]);
  await befriend(api, a, b);
  const aWs = await api.socket(a.cookie);
  const call = await start(api, a, b);
  const { id, startedAt } = call.call;
  const seat = await enter(aWs, call);
  const token = await issue(api, a, id, seat.seatToken);
  lab.advance(44_999);
  assert.equal((await details(api, a, id)).phase, 'ringing');
  lab.advance(1);
  const alone = (await state(aWs, id, 'alone')).payload.call;
  assert.equal(alone.serverNow, startedAt + 45_000);
  assert.equal(alone.attemptResult, 'no_answer');
  const missedWhileOpen = await callEntry(api, b, a, alone.messageId);
  assert.equal(missedWhileOpen.call.outcome, 'live');
  assert.equal(missedWhileOpen.call.missedAt, call.call.ringingExpiresAt);
  assert.equal(alone.aloneDeadline, startedAt + 300_000);
  assert.equal((await action(api, b, id, 'accept')).disposition, 'stale');

  const ring = await action(api, a, id, 're-ring');
  assert.equal(ring.call.attempt, 2);
  assert.equal(ring.call.ringingExpiresAt, startedAt + 90_000);
  assert.equal(ring.call.aloneDeadline, startedAt + 345_000);
  assert.equal((await action(api, a, id, 're-ring')).disposition, 'stale');
  assert.equal((await action(api, b, id, 'decline')).disposition, 'stale');
  lab.advance(299_999);
  assert.equal((await details(api, a, id)).phase, 'alone');
  assert.equal(lab.evicted.length, 0);
  lab.failRemoval(2);
  lab.advance(1);
  const closed = (await state(aWs, id, 'closed')).payload.call;
  assert.equal(closed.endedAt, startedAt + 345_000);
  assert.equal(closed.endReason, 'alone_timeout');
  assert.equal((await callEntry(api, b, a, closed.messageId)).call.outcome, 'no_answer');
  assert.equal((await missedCounts(api, b))[0]?.count, 1);
  assert.equal(closed.endedByUserId, a.id);
  assert.equal((await lab.gate.authorize(new URL(token.url).search)).ok, false);
  await waitForWsType(aWs.frames, 'room.left', ({ payload }) => payload.roomId === seat.roomId);
  await until(() => lab.evicted.some(({ peerId }) => peerId === seat.peerId), 'the failed removal was retried');

  lab.advance(86_399_999);
  assert.equal((await details(api, a, id)).phase, 'closed');
  lab.advance(1);
  const deadline = Date.now() + 5_000;
  while ((await request(api.socketPath, { pathname: `${basePath}/${id}`, cookie: a.cookie })).status === 200) {
    assert.ok(Date.now() < deadline, 'closed call should be pruned');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal((await lab.pool.query('SELECT id FROM rooms WHERE id=$1', [seat.roomId])).rowCount, 0);
  const { rows } = await lab.pool.query<{ outcome: string }>(
    "SELECT metadata->'call'->>'outcome' AS outcome FROM direct_messages"
  );
  assert.deepEqual(rows, [{ outcome: 'no_answer' }]);
});

class GateSocket extends EventEmitter {
  destroyed = false;
  writable = true;
  writableEnded = false;
  writes: string[] = [];
  write(data: string | Buffer) {
    this.writes.push(data.toString());
    return true;
  }
  end(data?: string | Buffer) {
    if (data !== undefined) this.writes.push(data.toString());
    this.writableEnded = true;
  }
  resume() {
    return this;
  }
  destroy() {
    this.destroyed = true;
  }
  pipe<T>(destination: T): T {
    return destination;
  }
}

test('only a client that declares call E2EE gets a call token, and that token may update attributes', async (t) => {
  const lab = await setup(t);
  const api = await lab.boot();
  const [a, b] = await Promise.all([api.account('alice'), api.account('bob')]);
  await befriend(api, a, b);
  const aWs = await api.socket(a.cookie);
  const call = await start(api, a, b);
  const seat = await enter(aWs, call);
  const ask = (account: Account, body: Record<string, unknown>) =>
    request(api.socketPath, {
      method: 'POST',
      pathname: `${basePath}/${call.call.id}/livekit-token`,
      cookie: account.cookie,
      body
    });
  const outdated = await ask(a, { seatToken: seat.seatToken });
  assert.deepEqual([outdated.status, outdated.body.code], [426, 'client_outdated']);
  // The seat proof is checked first: someone else's seat token is still just not found.
  const stranger = await ask(b, { seatToken: seat.seatToken, e2ee: 1 });
  assert.deepEqual([stranger.status, stranger.body.code], [404, 'call_not_found']);
  const encrypted = await request(
    api.socketPath,
    {
      method: 'POST',
      pathname: `${basePath}/${call.call.id}/livekit-token`,
      cookie: a.cookie,
      body: { seatToken: seat.seatToken, e2ee: 1 }
    },
    LiveKitAdmission
  );
  assert.equal(encrypted.status, 200);
  assert.equal(canUpdateAttributes(encrypted.body.token), true);
});

test('the gate tunnels a seated call credential and drops it when the seat leaves before upstream', async (t) => {
  const lab = await setup(t);
  const api = await lab.boot();
  const [a, b] = await Promise.all([api.account('alice'), api.account('bob')]);
  await befriend(api, a, b);
  const aWs = await api.socket(a.cookie);
  const call = await start(api, a, b);
  const seat = await enter(aWs, call);
  const token = await issue(api, a, call.call.id, seat.seatToken);
  const url = `/rtc${new URL(token.url).search}&access_token=${token.token}`;
  const server = lab.gate.createServer();
  async function upgrade(beforeUpstream?: () => Promise<unknown>) {
    const client = new GateSocket();
    const upstream = new GateSocket();
    const connect = mock.method(net, 'connect', () => upstream);
    try {
      server.emit('upgrade', { url, headers: {} }, client, Buffer.alloc(0));
      await until(() => connect.mock.callCount() > 0, 'the gate opened its upstream');
      await beforeUpstream?.();
      upstream.emit('connect');
      await until(() => upstream.writes.length > 0 || upstream.destroyed, 'the gate decided the upgrade');
    } finally {
      connect.mock.restore();
    }
    return upstream;
  }

  assert.match((await upgrade()).writes[0] ?? '', /^GET \/rtc/);
  const late = await upgrade(async () => {
    await action(api, a, call.call.id, 'leave', 1, seat.seatToken);
    await until(
      () => lab.evicted.some(({ roomId, peerId }) => roomId === seat.roomId && peerId === seat.peerId),
      'the seat was removed before upstream connected'
    );
  });
  assert.deepEqual(late.writes, []);
  assert.equal(late.destroyed, true);
});

test('websocket leave fences token issuance and anonymizes diagnostics during a held LiveKit removal', async (t) => {
  const lab = await setup(t);
  const api = await lab.boot();
  const [a, b] = await Promise.all([api.account('alice'), api.account('bob')]);
  await befriend(api, a, b);
  const [aWs, bWs] = await Promise.all([api.socket(a.cookie), api.socket(b.cookie)]);
  const call = await start(api, a, b);
  const { id } = call.call;
  await enter(aWs, call);
  const seat = await enter(bWs, await action(api, b, id, 'accept'));
  await state(aWs, id, 'connected');
  const credential = await issue(api, b, id, seat.seatToken);
  const gateUrl = new URL(credential.url).search;
  assert.equal((await lab.gate.authorize(gateUrl)).ok, true);
  const boundary = createCredentialBoundaryService({
    roomStore: createGateCredentialRepository({ db: kyselyOn(lab.pool) }),
    secret: gateSecret
  });
  const verified = Promise.withResolvers<void>();
  const continueGate = Promise.withResolvers<void>();
  const racingGate = createLiveKitAuthGateService({
    pool: lab.pool,
    superviseWidgets: false,
    boundary: {
      assertReady: boundary.assertReady,
      async authorizeCredential(value) {
        const result = await boundary.authorizeCredential(value);
        verified.resolve();
        await continueGate.promise;
        return result;
      }
    }
  });
  const racingDecision = racingGate.authorize(gateUrl);
  const target = { roomId: seat.roomId, peerId: seat.peerId, sessionToken: seat.seatToken };
  sendRawWs(bWs.ws, {
    type: 'room.voice.report',
    payload: { ...target, ...micRecovery }
  });
  const hold = lab.holdRemoval();
  try {
    await promptly(verified.promise);
    sendRawWs(bWs.ws, { type: 'room.leave', payload: target });
    await promptly(hold.started);
    const duringRemoval = await promptly(
      request(api.socketPath, {
        method: 'POST',
        pathname: `${basePath}/${id}/livekit-token`,
        cookie: b.cookie,
        body: { seatToken: seat.seatToken, e2ee: 1 }
      })
    );
    assert.equal(duringRemoval.status, 404);
    assert.equal((await lab.gate.authorize(gateUrl)).ok, false);
    continueGate.resolve();
    assert.equal((await racingDecision).ok, false);
  } finally {
    continueGate.resolve();
    hold.unblock();
  }
  await until(() => lab.evicted.some(({ peerId }) => peerId === seat.peerId), 'the departed seat was removed');
  assert.equal((await lab.gate.authorize(gateUrl)).ok, false);
  assert.equal((await details(api, a, id)).phase, 'alone');
  for (const event of [LOG_EVENTS.ROOM_LEFT, LOG_EVENTS.ROOM_MIC_STALL_RECOVERY]) {
    const record = lab.logs.find((line) => line.includes(`"evt":"${event}"`));
    assert.ok(record, event);
    assert.doesNotMatch(record, /"(roomId|userId|connId)":/);
  }
});

test('closing a call fences socket commands even when LiveKit removal fails and is retried', async (t) => {
  const lab = await setup(t);
  const api = await lab.boot();
  const [a, b] = await Promise.all([api.account('alice'), api.account('bob')]);
  await befriend(api, a, b);
  const socket = await api.socket(a.cookie);
  const call = await start(api, a, b);
  const seat = await enter(socket, call);
  const target = { roomId: seat.roomId, peerId: seat.peerId, sessionToken: seat.seatToken };
  lab.failRemoval(1);
  const hold = lab.holdRemoval();
  try {
    lab.advance(300_000);
    await state(socket, call.call.id, 'closed');
    await promptly(hold.started);
    sendRawWs(socket.ws, { id: 'closed-leave', type: 'room.leave', payload: target });
    sendRawWs(socket.ws, {
      type: 'room.voice.report',
      payload: { ...target, ...micRecovery }
    });
    sendRawWs(socket.ws, { id: 'closed-media', type: 'room.media.request', payload: { ...target, kind: 'camera' } });
    sendRawWs(socket.ws, {
      id: 'closed-update',
      type: 'room.peer.update',
      payload: { ...target, patch: { camera: true } }
    });
    await waitForWsType(socket.frames, 'error', ({ id }) => id === 'closed-media');
    await waitForWsType(socket.frames, 'error', ({ id }) => id === 'closed-update');
    assert.ok(!socket.frames.some((frame) => frame.id === 'closed-leave' || frame.type === 'room.media.grant'));
    assert.ok(!lab.logs.some((line) => line.includes(LOG_EVENTS.ROOM_MIC_STALL_RECOVERY)));
  } finally {
    hold.unblock();
  }
  await until(() => lab.evicted.some(({ peerId }) => peerId === seat.peerId), 'the failed removal was retried');
});

test('a re-ring invalidates the recipient’s unconsumed handoff and keeps the inviter seated', async (t) => {
  const lab = await setup(t);
  const api = await lab.boot();
  const [a, b] = await Promise.all([api.account('alice'), api.account('bob')]);
  await befriend(api, a, b);
  const [aWs, bWs] = await Promise.all([api.socket(a.cookie), api.socket(b.cookie)]);
  const call = await start(api, a, b);
  const { id } = call.call;
  const inviter = await enter(aWs, call);
  lab.advance(45_000);
  const old = await action(api, b, id, 'join');
  assert.ok(old.voiceAdmission);

  const rerung = await action(api, a, id, 're-ring');
  assert.equal(rerung.call.attempt, 2);
  sendRawWs(bWs.ws, {
    id: 'old-handoff',
    type: 'call.voice.join',
    payload: { callId: id, seatToken: old.voiceAdmission.seatToken }
  });
  assert.equal(
    (await waitForWsType(bWs.frames, 'error', (frame) => frame.id === 'old-handoff')).error.code,
    'call_not_found'
  );
  await issue(api, a, id, inviter.seatToken);
  const accepted = await action(api, b, id, 'accept', 2);
  assert.notEqual(accepted.voiceAdmission?.seatToken, old.voiceAdmission.seatToken);
  await enter(bWs, accepted);
  await state(aWs, id, 'connected');
});

test('a friend who answered and left can be rung again at once despite the Ring rate window', async (t) => {
  const lab = await setup(t, { RING_RATE_LIMIT: '1', RING_RATE_WINDOW_MS: '30000' });
  const api = await lab.boot();
  const [a, b] = await Promise.all([api.account('alice'), api.account('bob')]);
  await befriend(api, a, b);
  const [aWs, bWs] = await Promise.all([api.socket(a.cookie), api.socket(b.cookie)]);
  const call = await start(api, a, b);
  const { id } = call.call;
  await enter(aWs, call);
  const accepted = await action(api, b, id, 'accept');
  const bSeat = await enter(bWs, accepted);
  await state(aWs, id, 'connected');

  lab.advance(5_000);
  assert.equal((await action(api, b, id, 'leave', 1, bSeat.seatToken)).call.phase, 'alone');
  const rerung = await action(api, a, id, 're-ring');
  assert.equal(rerung.call.attempt, 2);
  assert.equal(rerung.call.phase, 'ringing');
});

test('transferring the solo seat preserves a never-answered call’s history outcome', async (t) => {
  const lab = await setup(t);
  const api = await lab.boot();
  const [a, b] = await Promise.all([api.account('alice'), api.account('bob')]);
  await befriend(api, a, b);
  const [first, second] = await Promise.all([api.socket(a.cookie), api.socket(a.cookie)]);
  const call = await start(api, a, b);
  const { id, messageId } = call.call;
  await enter(first, call);
  lab.advance(45_000);
  const alone = await details(api, a, id);
  const transfer = await action(api, a, id, 'join', 1, undefined, alone.revision);
  assert.equal(transfer.call.phase, 'alone');
  assert.equal(transfer.call.attemptResult, 'no_answer');
  const seat = await enter(second, transfer);
  const closed = await action(api, a, id, 'leave', 1, seat.seatToken);
  assert.equal(closed.call.endReason, 'no_answer');
  assert.equal((await callEntry(api, a, b, messageId)).call.outcome, 'no_answer');
});

test('a held LiveKit removal leaves another pair’s accept and legacy Ring delivery free to finish', async (t) => {
  const lab = await setup(t);
  const api = await lab.boot();
  const [a, b, c, d] = await Promise.all([
    api.account('alice'),
    api.account('bob'),
    api.account('carol'),
    api.account('dave')
  ]);
  await Promise.all([befriend(api, a, b), befriend(api, c, d)]);
  const socket = await api.socket(a.cookie);
  const expiring = await start(api, a, b);
  await enter(socket, expiring);
  lab.advance(295_000);
  const separate = await start(api, c, d);
  await lab.pool.query("INSERT INTO rooms(id,name) VALUES('ordinary','Team')");
  const held = lab.holdRemoval();
  try {
    lab.advance(5_000);
    await promptly(held.started);
    const accept = await promptly(action(api, d, separate.call.id, 'accept'));
    assert.equal(accept.disposition, 'accept');
    const invitation = await request(
      api.socketPath,
      {
        method: 'POST',
        pathname: '/api/rings',
        body: { roomId: 'ordinary', userId: b.id, clientRequestId: randomUUID() },
        cookie: a.cookie
      },
      RingAnswer
    );
    assert.equal(invitation.status, 200);
    await until(
      async () =>
        (await lab.pool.query('SELECT 1 FROM ring_delivery_outbox WHERE ring_id=$1', [invitation.body.ring.id]))
          .rowCount === 0,
      'the ordinary Ring worker finished the invite delivery'
    );
  } finally {
    held.unblock();
  }
});

test('a leased seat reconnects, stops counting mutual time during the gap, then expires to a new solo clock', async (t) => {
  const lab = await setup(t);
  const api = await lab.boot();
  const [a, b] = await Promise.all([api.account('alice'), api.account('bob')]);
  await befriend(api, a, b);
  const [aWs, bWs] = await Promise.all([api.socket(a.cookie), api.socket(b.cookie)]);
  const call = await start(api, a, b);
  const { id, startedAt } = call.call;
  await enter(aWs, call);
  const accepted = await action(api, b, id, 'accept');
  const bSeat = await enter(bWs, accepted);
  const oldToken = await issue(api, b, id, bSeat.seatToken);
  const connected = (await state(aWs, id, 'connected')).payload.call;
  lab.advance(2_000);
  bWs.ws.terminate();
  const reconnect = (await state(aWs, id, 'connecting', connected.revision)).payload.call;
  assert.equal(reconnect.seats?.find((seat) => seat.userId === b.id)?.reconnectUntil, startedAt + 2_000 + grace);
  assert.equal(reconnect.durationMs, 2_000);
  lab.advance(grace - 1);
  const replacement = await api.socket(b.cookie);
  await enter(replacement, accepted);
  const resumed = (await state(aWs, id, 'connected', reconnect.revision)).payload.call;
  assert.equal(resumed.durationMs, 2_000);
  assert.equal((await action(api, b, id, 'leave', 1, bSeat.seatToken, connected.revision)).disposition, 'stale');
  assert.equal((await lab.gate.authorize(new URL(oldToken.url).search)).ok, false);
  lab.advance(3_000);
  replacement.ws.terminate();
  const gap = (await state(aWs, id, 'connecting', resumed.revision)).payload.call;
  assert.equal(gap.durationMs, 5_000);
  const expiredAt = lab.advance(grace);
  const alone = (await state(aWs, id, 'alone', gap.revision)).payload.call;
  assert.equal(alone.aloneDeadline, expiredAt + 300_000);
  assert.equal(alone.seats?.find((seat) => seat.userId === b.id)?.status, 'absent');
  assert.equal(alone.durationMs, 5_000);

  aWs.ws.terminate();
  const peer = await api.socket(b.cookie);
  await until(
    async () => (await details(api, b, id)).seats?.find((seat) => seat.userId === a.id)?.status === 'reconnecting',
    'the remaining seat enters reconnecting before the fake clock advances'
  );
  const soloGap = await details(api, b, id);
  assert.equal(soloGap.aloneDeadline, alone.aloneDeadline);
  lab.advance(10);
  const aReplacement = await api.socket(a.cookie);
  await enter(aReplacement, call);
  assert.equal((await details(api, b, id)).aloneDeadline, alone.aloneDeadline);
  await enter(peer, await action(api, b, id, 'join'));
  await state(aReplacement, id, 'connected');
});

test('block, unfriend, and account deletion close a call as unavailable', async (t) => {
  const lab = await setup(t);
  const api = await lab.boot();
  const a = await api.account('alice');
  for (const change of ['block', 'unfriend', 'delete'] as const) {
    const b = await api.account(change);
    await befriend(api, a, b);
    const [aWs, bWs] = await Promise.all([api.socket(a.cookie), api.socket(b.cookie)]);
    const live = await start(api, a, b);
    const seat = await enter(aWs, live);
    await enter(bWs, await action(api, b, live.call.id, 'accept'));
    await state(aWs, live.call.id, 'connected');
    const token = await issue(api, a, live.call.id, seat.seatToken);
    const update =
      change === 'delete'
        ? {
            method: 'POST',
            pathname: '/api/auth/account/deletion',
            cookie: b.cookie,
            body: { currentPassword: 'password123' }
          }
        : change === 'unfriend'
          ? { method: 'DELETE', pathname: `/api/friends/${b.id}`, cookie: a.cookie }
          : { method: 'PUT', pathname: `/api/blocks/${b.id}`, cookie: a.cookie };
    const response = await request(api.socketPath, update);
    assert.ok(response.status >= 200 && response.status < 300, JSON.stringify(response.body));
    assert.equal((await lab.gate.authorize(new URL(token.url).search)).ok, false);
    assert.equal((await state(aWs, live.call.id, 'closed')).payload.call.endReason, 'unavailable');
    aWs.ws.terminate();
    bWs.ws.terminate();
  }
});

test('a re-ring from the peer resets the unanswered cap while an outgoing call leaves it intact', async (t) => {
  const lab = await setup(t);
  const api = await lab.boot();
  const [alice, bob] = await Promise.all([api.account('alice'), api.account('bob')]);
  await Promise.all([setCallAudience(api, alice, 'everyone'), setCallAudience(api, bob, 'everyone')]);
  const send = () =>
    request(api.socketPath, {
      method: 'POST',
      pathname: `/api/dm/${bob.id}`,
      cookie: alice.cookie,
      body: { text: 'Hello' }
    });
  for (let i = 0; i < 2; i++) assert.equal((await send()).status, 201);
  const [aliceWs, bobWs] = await Promise.all([api.socket(alice.cookie), api.socket(bob.cookie)]);
  const live = await start(api, alice, bob);
  assert.equal((await send()).status, 201);
  assert.equal((await send()).body.code, 'unanswered_cap_reached');
  const seat = await enter(aliceWs, live);
  const bobSeat = await enter(bobWs, await action(api, bob, live.call.id, 'accept'));
  await state(bobWs, live.call.id, 'connected');
  const left = await action(api, alice, live.call.id, 'leave', 1, seat.seatToken);
  assert.equal(left.call.phase, 'alone');
  const rerung = await action(api, bob, live.call.id, 're-ring');
  assert.equal(rerung.call.attempt, 2);
  assert.equal(rerung.call.attemptInviterUserId, bob.id);
  await waitForWsType(aliceWs.frames, 'call.incoming', (frame) => frame.payload.attempt === 2);
  assert.equal((await send()).status, 201);

  // Bob's re-ring makes him the inviter; Alice takes calls from everyone, so
  // his seat still reaches the room (test/admission covers the refusals).
  const bobToken = await issue(api, bob, live.call.id, bobSeat.seatToken);
  assert.equal((await lab.gate.authorize(new URL(bobToken.url).search)).ok, true);
});

test('a participant can open a stored private missed-call target after closing calls to strangers', async (t) => {
  const lab = await setup(t);
  const api = await lab.boot();
  const [alice, bob, outsider] = await Promise.all([api.account('alice'), api.account('bob'), api.account('outsider')]);
  await setCallAudience(api, bob, 'everyone');
  const privacy = await request(api.socketPath, {
    method: 'PUT',
    pathname: '/api/notifications/privacy',
    cookie: bob.cookie,
    body: { privateNotifications: true }
  });
  assert.equal(privacy.status, 200);
  const bobWs = await api.socket(bob.cookie);
  const { call } = await start(api, alice, bob);
  lab.advance(45_000);
  await details(api, bob, call.id);
  await waitForWsType(bobWs.frames, 'call.missed.updated', (frame) => frame.payload.count === 1);
  await setCallAudience(api, bob, 'friends');
  const pathname = `${basePath}/notification/${call.id}`;
  const target = await request(api.socketPath, { pathname, cookie: bob.cookie }, CallNotificationTarget);
  assert.equal(target.body.peerUserId, alice.id);
  assert.equal((await request(api.socketPath, { pathname, cookie: outsider.cookie })).status, 404);
});

test('restart gives an empty call one lease of grace and disabling calls preserves existing actions', async (t) => {
  const lab = await setup(t);
  const original = await lab.boot();
  const [a, b, c] = await Promise.all([original.account('alice'), original.account('bob'), original.account('carol')]);
  await befriend(original, a, b);
  await befriend(original, a, c);
  const open = await start(original, a, b);
  const abandoned = await start(original, a, c);
  await original.close();
  const restartAt = lab.advance(15_000);
  const api = await lab.boot('false');
  const restart = await details(api, a, open.call.id);
  assert.equal(restart.phase, 'alone');
  assert.equal(restart.aloneDeadline, restartAt + grace);
  assert.equal(
    (
      await request(api.socketPath, {
        method: 'POST',
        pathname: basePath,
        cookie: a.cookie,
        body: { peerUserId: b.id, clientRequestId: randomUUID() }
      })
    ).body.code,
    'call_disabled'
  );
  const aWs = await api.socket(a.cookie);
  const resumed = await action(api, a, open.call.id, 'join');
  const seat = await enter(aWs, resumed);
  const refused = await request(api.socketPath, {
    method: 'POST',
    pathname: `${basePath}/${open.call.id}/actions`,
    cookie: a.cookie,
    body: { action: 're-ring', expectedAttempt: 1, clientRequestId: randomUUID() }
  });
  assert.equal(refused.body.code, 'call_disabled');
  assert.equal((await action(api, a, open.call.id, 'leave', 1, seat.seatToken)).call.phase, 'closed');
  lab.advance(grace - 1);
  assert.equal((await details(api, a, abandoned.call.id)).phase, 'alone');
  lab.advance(1);
  assert.equal((await state(aWs, abandoned.call.id, 'closed')).payload.call.endReason, 'no_answer');
});

test('restart preserves the last mutual checkpoint and starts without waiting for old LiveKit seats', async (t) => {
  const lab = await setup(t);
  const original = await lab.boot();
  const [a, b] = await Promise.all([original.account('alice'), original.account('bob')]);
  await befriend(original, a, b);
  const [aWs, bWs] = await Promise.all([original.socket(a.cookie), original.socket(b.cookie)]);
  const call = await start(original, a, b);
  const { id, messageId } = call.call;
  await enter(aWs, call);
  await enter(bWs, await action(original, b, id, 'accept'));
  await state(aWs, id, 'connected');
  lab.advance(4_000);
  await until(async () => {
    const { rows } = await lab.pool.query<{ mutual_ms: string }>(
      "SELECT mutual_ms FROM room_rings WHERE id=$1 AND call_phase='connected'",
      [id]
    );
    return Number(rows[0]?.mutual_ms) === 4_000;
  }, 'the sweeper checkpointed the connected interval');
  await original.close();

  const restartAt = lab.advance(90_000);
  const held = lab.holdRemoval();
  try {
    const api = await promptly(lab.boot());
    await promptly(held.started);
    const recovered = await details(api, a, id);
    assert.equal(recovered.phase, 'alone');
    assert.equal(recovered.aloneDeadline, restartAt + grace);
    assert.equal(recovered.durationMs, 4_000);
    lab.advance(grace);
    assert.equal((await details(api, a, id)).phase, 'closed');
    assert.equal((await callEntry(api, b, a, messageId)).call.durationMs, 4_000);
  } finally {
    held.unblock();
  }
});

test('the start quota ignores replays and the caller can cancel a ringing attempt', async (t) => {
  const lab = await setup(t, { RING_RATE_LIMIT: '1', RING_RATE_WINDOW_MS: '30000' });
  const api = await lab.boot();
  const [a, b, stranger] = await Promise.all([api.account('alice'), api.account('bob'), api.account('stranger')]);
  const tryStart = (peer: Account, clientRequestId = randomUUID()) =>
    request(api.socketPath, {
      method: 'POST',
      pathname: basePath,
      cookie: a.cookie,
      body: { peerUserId: peer.id, clientRequestId }
    });
  assert.equal((await tryStart(stranger)).body.code, 'calls_closed');
  await befriend(api, a, b);
  const aWs = await api.socket(a.cookie);
  const requestId = randomUUID();
  const call = await start(api, a, b, requestId);
  const seat = await enter(aWs, call);
  const coalescedRequestId = randomUUID();
  assert.equal((await start(api, a, b, coalescedRequestId)).call.id, call.call.id);
  const cancelled = await action(api, a, call.call.id, 'leave', 1, seat.seatToken);
  assert.equal(cancelled.call.endReason, 'cancelled');
  assert.equal(cancelled.call.attemptResult, 'cancelled');
  const missed = await callEntry(api, b, a, call.call.messageId);
  assert.equal(missed.call.outcome, 'cancelled');
  assert.ok(missed.call.missedAt);
  assert.equal((await start(api, a, b, requestId)).call.id, call.call.id);
  assert.equal((await tryStart(stranger, requestId)).body.code, 'call_request_conflict');
  const limited = await tryStart(b);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers['retry-after'], '30');
  assert.equal(limited.body.code, 'call_rate_limited');
  lab.advance(30_000);
  assert.equal((await start(api, a, b, coalescedRequestId)).call.id, call.call.id);
  assert.notEqual((await start(api, a, b)).call.id, call.call.id);
});

test('non-friends can call with permission, record missed calls and lose admission when privacy changes', async (t) => {
  const lab = await setup(t);
  const api = await lab.boot();
  const [alice, bob] = await Promise.all([api.account('alice'), api.account('bob')]);
  const privacy = (callsFrom: 'friends' | 'everyone') =>
    request(api.socketPath, {
      method: 'PUT',
      pathname: '/api/privacy',
      cookie: bob.cookie,
      body: { messagesFrom: 'everyone', callsFrom }
    });
  assert.equal((await privacy('everyone')).status, 200);
  const socket = await api.socket(alice.cookie);
  const first = await start(api, alice, bob);
  const firstSeat = await enter(socket, first);
  await action(api, alice, first.call.id, 'leave', 1, firstSeat.seatToken);
  const { body: bootstrap } = await request(api.socketPath, { pathname: basePath, cookie: bob.cookie }, CallBootstrap);
  assert.equal(bootstrap.missed.find((entry) => entry.peerUserId === alice.id)?.count, 1);

  const message = () =>
    request(api.socketPath, {
      method: 'POST',
      pathname: `/api/dm/${alice.id}`,
      cookie: bob.cookie,
      body: { text: 'Message' }
    });
  for (let count = 0; count < 3; count++) assert.equal((await message()).status, 201);
  assert.equal((await message()).body.code, 'unanswered_cap_reached');

  const second = await start(api, alice, bob);
  assert.equal((await message()).status, 201, 'a call from the peer resets the unanswered count');
  const secondSeat = await enter(socket, second);
  const token = await issue(api, alice, second.call.id, secondSeat.seatToken);
  assert.equal((await lab.gate.authorize(new URL(token.url).search)).ok, true);
  assert.equal((await privacy('friends')).status, 200);
  assert.equal((await lab.gate.authorize(new URL(token.url).search)).ok, false);
});

test('misses acknowledge only through an issued watermark on both devices and clear on connection', async (t) => {
  const lab = await setup(t);
  const api = await lab.boot();
  const [a, b, outsider] = await Promise.all([api.account('alice'), api.account('bob'), api.account('outsider')]);
  await befriend(api, a, b);
  const aWs = await api.socket(a.cookie);
  const bWs = await api.socket(b.cookie);
  const anotherDevice = await api.socket(b.cookie);

  const first = await start(api, a, b);
  const firstSeat = await enter(aWs, first);
  await action(api, a, first.call.id, 'leave', 1, firstSeat.seatToken);
  const [one] = await missedCounts(api, b);
  assert.ok(one?.watermark);
  assert.equal(one.count, 1);
  assert.equal(one.peerUserId, a.id);
  const firstEvent = await waitForWsType(bWs.frames, 'call.missed.updated', (frame) => frame.payload.count === 1);
  assert.deepEqual(firstEvent.payload.watermark, one.watermark);

  // A later committed miss can have the same timestamp as the previous mark.
  const second = await start(api, a, b);
  const secondSeat = await enter(aWs, second);
  await action(api, a, second.call.id, 'leave', 1, secondSeat.seatToken);
  const [two] = await missedCounts(api, b);
  assert.equal(two?.count, 2);
  assert.equal(two.watermark?.missedAt, one.watermark.missedAt);
  assert.equal(two.watermark?.messageId, second.call.messageId);
  assert.deepEqual(await missedCounts(api, a), []);

  const see = (viewer: Account, peer: Account, watermark: NonNullable<typeof one.watermark>) =>
    request(
      api.socketPath,
      {
        method: 'POST',
        pathname: `${basePath}/missed/${peer.id}/seen`,
        cookie: viewer.cookie,
        body: { watermark }
      },
      CallMissedSeenAnswer
    );
  assert.equal((await see(outsider, a, one.watermark)).body.count, 0);
  const ack = await see(b, a, one.watermark);
  assert.equal(ack.body.count, 1);
  assert.deepEqual(ack.body.watermark, two.watermark);
  for (const socket of [bWs, anotherDevice]) {
    const { payload } = await waitForWsType(
      socket.frames,
      'call.missed.updated',
      (f) => f.payload.revision === ack.body.revision
    );
    assert.equal(payload.count, 1);
  }
  assert.equal((await see(b, a, one.watermark)).body.count, 1);
  assert.ok(two.watermark);
  assert.equal((await see(b, a, two.watermark)).body.count, 0);

  const live = await start(api, a, b);
  await enter(aWs, live);
  const newMessage = await waitForWsType(bWs.frames, 'dm.message', (f) => f.payload.message.id === live.call.messageId);
  assert.equal(newMessage.payload.message.call?.revision, 1);
  lab.advance(44_999);
  assert.deepEqual(await missedCounts(api, b), []);
  lab.advance(1);
  const whileWaiting = await waitForWsType(
    bWs.frames,
    'dm.message.edited',
    (f) =>
      f.payload.message.call?.missedAt === live.call.ringingExpiresAt && f.payload.message.id === live.call.messageId
  );
  assert.equal((await missedCounts(api, b))[0]?.count, 1);
  const receiver = await action(api, b, live.call.id, 'join');
  await enter(anotherDevice, receiver);
  await state(aWs, live.call.id, 'connected');
  const latest = (await callEntry(api, b, a, live.call.messageId)).call;
  const stale = whileWaiting.payload.message.call;
  assert.ok(stale);
  assert.ok(latest.revision > stale.revision);
  assert.equal(latest.missedAt, null);
  assert.equal(await updateCallMessage(kyselyOn(lab.pool), live.call.messageId, stale), null);
  assert.deepEqual((await callEntry(api, b, a, live.call.messageId)).call, latest);
  assert.deepEqual(await missedCounts(api, b), []);
  const frames = aWs.frames.flatMap((frame) =>
    (frame.type === 'dm.message' || frame.type === 'dm.message.edited') &&
    frame.payload.message.id === live.call.messageId &&
    frame.payload.message.call
      ? [frame.payload.message.call.revision]
      : []
  );
  assert.ok(frames.length >= 3);
  assert.deepEqual(
    frames,
    [...new Set(frames)].sort((a, b) => a - b)
  );
});

test('voice call history cannot be edited, quoted or reacted to and supports deletion', async (t) => {
  const lab = await setup(t);
  const api = await lab.boot();
  const [a, b, outsider] = await Promise.all([api.account('alice'), api.account('bob'), api.account('outsider')]);
  await befriend(api, a, b);
  const aWs = await api.socket(a.cookie);
  const bWs = await api.socket(b.cookie);
  const started = await start(api, a, b);
  const seat = await enter(aWs, started);
  const { id, messageId } = started.call;
  const path = `/api/dm/${b.id}`;
  const edit = await request(api.socketPath, {
    method: 'PATCH',
    pathname: `${path}/messages/${messageId}`,
    cookie: a.cookie,
    body: { text: 'Changed' }
  });
  assert.equal(edit.body.code, 'message_edit_forbidden');
  const reply = await request(api.socketPath, {
    method: 'POST',
    pathname: path,
    cookie: a.cookie,
    body: { text: 'Reply', replyTo: { messageId } }
  });
  assert.equal(reply.body.code, 'reply_unavailable');
  const reaction = await request(api.socketPath, {
    method: 'PUT',
    pathname: `/api/reactions/dm/${b.id}/${messageId}`,
    cookie: a.cookie,
    body: { active: true, emoji: '👍' }
  });
  assert.equal(reaction.status, 404);
  const target = `${basePath}/notification/${id}`;
  assert.equal((await request(api.socketPath, { pathname: target, cookie: outsider.cookie })).status, 404);
  assert.equal(
    (await request(api.socketPath, { pathname: target, cookie: b.cookie }, CallNotificationTarget)).body.peerUserId,
    a.id
  );
  await action(api, a, id, 'leave', 1, seat.seatToken);
  const mark = await waitForWsType(bWs.frames, 'call.missed.updated', (frame) => frame.payload.count === 1);
  assert.equal(
    (
      await request(api.socketPath, {
        method: 'DELETE',
        pathname: `/api/friends/${b.id}`,
        cookie: a.cookie
      })
    ).status,
    200
  );
  const retained = await waitForWsType(
    bWs.frames,
    'call.missed.updated',
    (frame) => frame.payload.revision > mark.payload.revision && frame.payload.count === 1
  );
  await befriend(api, a, b);
  const restored = await waitForWsType(
    bWs.frames,
    'call.missed.updated',
    (frame) => frame.payload.revision > retained.payload.revision && frame.payload.count === 1
  );
  assert.equal(
    (
      await request(api.socketPath, {
        method: 'DELETE',
        pathname: `${path}/messages/${messageId}`,
        cookie: a.cookie
      })
    ).status,
    200
  );
  await waitForWsType(
    bWs.frames,
    'call.missed.updated',
    (frame) => frame.payload.revision > restored.payload.revision && frame.payload.count === 0
  );
  assert.deepEqual(await missedCounts(api, b), []);
  assert.equal((await request(api.socketPath, { pathname: target, cookie: b.cookie })).status, 404);
});
