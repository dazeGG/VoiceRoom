import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { ParticipantInfo, ParticipantPermission, ServerError, TrackSource } from 'livekit-server-sdk';
import { createCredentialBoundaryService } from '../../../src/domains/admission/credential-boundary.service.ts';
import { createGateCredentialRepository } from '../../../src/domains/admission/gate-credential.repository.ts';
import { createLiveKitCredentialProvider } from '../../../src/domains/admission/livekit-credential-provider.ts';
import { createPrivateCallMediaRepository } from '../../../src/domains/admission/private-call-media.repository.ts';
import {
  createPrivateCallOwnerRepository,
  type PrivateOwnerSeat
} from '../../../src/domains/admission/private-call-owner.repository.ts';
import { createPrivateCallVoice } from '../../../src/domains/admission/private-call-voice.service.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { seedVoiceCall } from '../../fixtures/voice-call.ts';

const skip = !process.env.TEST_DATABASE_URL;
const transitionPending = { code: 'livekit_gate_unavailable' };
const optIn = { mixed: true, optIn: true };

async function setup(t: TestContext) {
  const { pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const db = kyselyOn(pool);
  const owner = createPrivateCallOwnerRepository(db);
  const mediaRepo = createPrivateCallMediaRepository(db);
  const credentials = createGateCredentialRepository({ db });
  const boundary = createCredentialBoundaryService({
    roomStore: credentials,
    secret: 'private-test-gate-secret-32-bytes'
  });
  const provider = createLiveKitCredentialProvider({
    apiKey: 'fixture',
    apiSecret: 'private-test-livekit-secret-32-bytes',
    boundary,
    gateUrl: 'ws://127.0.0.1:3080'
  });
  const policy = { enabled: true, current: true, mixed: true, database: true };
  const participants = new Map<string, ParticipantInfo>();
  const lookup = (peer: string) => {
    const participant = participants.get(peer);
    if (!participant) throw new ServerError('twirp', 'participant does not exist', 404, 'not_found');
    return participant;
  };
  const sfu = {
    participant: async (_room: string, peer: string) => lookup(peer),
    grant: async (_room: string, peer: string) => {
      const participant = lookup(peer);
      participant.permission = new ParticipantPermission({
        canPublish: true,
        canSubscribe: true,
        canUpdateMetadata: true,
        canPublishSources: [TrackSource.MICROPHONE]
      });
      return participant;
    },
    remove: async (_room: string, peer: string) => {
      participants.delete(peer);
    }
  };
  const voice = createPrivateCallVoice({
    repo: () => (policy.database ? owner : null),
    enabled: () => policy.enabled,
    current: () => policy.current,
    sign: provider.privateCallBootstrap,
    participant: (...args) => sfu.participant(...args),
    grant: (...args) => sfu.grant(...args),
    remove: (...args) => sfu.remove(...args),
    media: {
      enabled: () => policy.mixed,
      repo: () => mediaRepo,
      grant: async (row) => lookup(row.peer_id)
    }
  });

  let callCount = 0;
  async function freshCall() {
    const number = ++callCount;
    const caller = `alice-${number}`;
    const recipient = `bob-${number}`;
    await db
      .insertInto('users')
      .values(
        [caller, recipient].map((id) => ({
          id,
          login: id,
          display_name: id,
          password_hash: 'fixture',
          calls_from: 'everyone'
        }))
      )
      .execute();
    const { callId, room } = await seedVoiceCall(pool, caller, recipient);
    const aliceId = 'c-' + randomUUID().replaceAll('-', '');
    const bobId = 'c-' + randomUUID().replaceAll('-', '');
    const seat = (accountId: string, peerId: string, remotePeerId: string): PrivateOwnerSeat => ({
      accountId,
      callId,
      roomId: room.id,
      peerId,
      remotePeerId,
      sessionHash: 'a'.repeat(64),
      seatProofHash: 'b'.repeat(64),
      transportId: 'c'.repeat(32)
    });
    return { alice: seat(caller, aliceId, bobId), bob: seat(recipient, bobId, aliceId) };
  }

  async function issueOrdinary(seat: PrivateOwnerSeat) {
    const result = await boundary.issueCredential({
      roomId: seat.roomId,
      peerId: seat.peerId,
      principal: { principalType: 'account', principalId: seat.accountId },
      call: true
    });
    assert.equal(result.status, 'issued');
    return result.credential;
  }

  async function bootstrap(seat: PrivateOwnerSeat, mixed = true, operationId = randomUUID()) {
    const response = await voice.bootstrap(seat, operationId, { ...optIn, mixed });
    const gate = new URL(response.url).searchParams.get('vr_gate_credential');
    assert.ok(gate);
    const authorization = await boundary.authorizeCredential(gate);
    assert.equal(authorization.ok, true);
    return { response, gate, claims: authorization.claims };
  }

  function observe(seat: PrivateOwnerSeat, generation: string) {
    const member = new ParticipantInfo({
      sid: `PA_${seat.accountId}`,
      identity: seat.peerId,
      attributes: {
        'vr.private.call': seat.callId,
        'vr.private.generation': generation,
        'vr.private.peer': seat.remotePeerId
      },
      permission: new ParticipantPermission({ canSubscribe: true, canUpdateMetadata: true })
    });
    participants.set(seat.peerId, member);
    return member;
  }

  async function connect(seat: PrivateOwnerSeat, mixed = true) {
    const { response, claims } = await bootstrap(seat, mixed);
    assert.equal(await owner.consumeForward(claims), true);
    observe(seat, response.generation);
    assert.deepEqual(await voice.activate(seat, response.generation), { ok: true });
    return response;
  }

  return {
    db,
    owner,
    voice,
    policy,
    boundary,
    sfu,
    participants,
    freshCall,
    issueOrdinary,
    bootstrap,
    observe,
    connect
  };
}

test(
  'private voice issues a replayable read-only credential until the gate consumes one forwarding right',
  { skip },
  async (t) => {
    const f = await setup(t);
    const { alice } = await f.freshCall();
    const operation = randomUUID();
    f.policy.database = false;
    await assert.rejects(f.voice.bootstrap(alice, operation, optIn), transitionPending);
    await f.voice.reconcile();
    f.policy.database = true;
    f.policy.enabled = false;
    await assert.rejects(f.voice.bootstrap(alice, operation, optIn), { code: 'native_voice_off' });
    f.policy.enabled = true;
    await assert.rejects(f.voice.bootstrap(alice, operation, { ...optIn, optIn: false }), {
      code: 'native_voice_ineligible'
    });
    f.policy.current = false;
    await assert.rejects(f.voice.bootstrap(alice, operation, optIn), { code: 'native_voice_ineligible' });
    f.policy.current = true;

    const { response, claims, gate } = await f.bootstrap(alice, true, operation);
    assert.equal(response.identity, alice.peerId);
    assert.equal(response.peer, alice.remotePeerId);
    assert.equal(response.callId, alice.callId);
    assert.equal(response.roomId, alice.roomId);
    assert.equal(response.ttlSeconds, 60);
    const payload = response.token.split('.')[1];
    assert.ok(payload);
    const token: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    assert.partialDeepStrictEqual(token, {
      attributes: {
        'vr.private.call': alice.callId,
        'vr.private.generation': response.generation,
        'vr.private.peer': alice.remotePeerId
      },
      video: { canPublish: false, canPublishData: false, canSubscribe: true, canPublishSources: [] }
    });
    assert.deepEqual((await f.bootstrap(alice, true, operation)).response, response);
    for (const seat of [
      { ...alice, sessionHash: 'different' },
      { ...alice, transportId: 'different' },
      { ...alice, seatProofHash: 'different' },
      { ...alice, peerId: 'changed-peer' },
      { ...alice, remotePeerId: 'changed-peer' }
    ])
      await assert.rejects(f.voice.bootstrap(seat, operation, optIn), transitionPending);
    await assert.rejects(f.voice.bootstrap(alice, randomUUID(), optIn), transitionPending);
    await assert.rejects(f.voice.bootstrap(alice, operation, { ...optIn, mixed: false }), transitionPending);
    for (const invalid of [
      { ...claims, call: undefined },
      { ...claims, pType: 'guest' as const },
      { ...claims, privateCall: 'invalid' },
      { ...claims, cid: 'invalid' },
      { ...claims, remotePeer: undefined },
      { ...claims, peer: 'different' }
    ]) {
      // Omit optional claims that were removed from the candidate payload.
      const { call, remotePeer, ...rest } = invalid;
      const attempted = { ...rest, ...(call && { call }), ...(remotePeer && { remotePeer }) };
      assert.equal(await f.owner.allowsForward(attempted), false);
      assert.equal(await f.owner.consumeForward(attempted), false);
    }
    await assert.rejects(f.voice.activate(alice, response.generation), transitionPending);
    assert.equal(await f.owner.allowsForward(claims), true);
    const forwarded = await Promise.all([f.owner.consumeForward(claims), f.owner.consumeForward(claims)]);
    assert.deepEqual(forwarded.toSorted(), [false, true]);
    assert.equal(await f.owner.allowsForward(claims), false);
    assert.equal(
      (await f.boundary.authorizeCredential(gate)).ok,
      true,
      'the gate still needs the credential for its post-dial recheck'
    );
  }
);

test(
  'ordinary seats and incompatible browser rotations fence private owner reservation in PostgreSQL',
  { skip },
  async (t) => {
    const f = await setup(t);
    const { alice, bob } = await f.freshCall();
    const operation = randomUUID();
    assert.equal(await f.owner.begin({ ...alice, roomId: 'missing' }, operation), null);
    assert.equal(await f.owner.begin({ ...alice, callId: randomUUID() }, operation), null);
    assert.equal(await f.owner.begin({ ...alice, accountId: 'outsider' }, operation), null);
    const a = await f.connect(alice);
    const privateOwner = await f.voice.lookup(alice.callId, alice.accountId);
    assert.ok(privateOwner);
    assert.equal(
      await f.owner.rotate(privateOwner),
      false,
      'a live helper must be removed before its browser seat is issued'
    );
    assert.equal(await f.owner.prepare(privateOwner, 'changed'), false, 'activation closes bootstrap enrollment');
    assert.equal(await f.voice.recoverSeat(alice.callId, alice.accountId, alice.peerId), null);
    const browser = await f.voice.rotate(alice, a.generation);
    assert.notEqual(browser, alice.peerId);
    assert.equal(await f.voice.rotate(alice, a.generation), browser);
    assert.equal((await f.voice.lookup(alice.callId, alice.accountId))?.phase, 'rotated');
    assert.equal(await f.owner.begin(alice, operation), null);
    assert.equal(await f.owner.begin(bob, operation), null, 'the invitee must attest to the newly rotated peer');
    const newBob = { ...bob, remotePeerId: browser };
    const retiredAccountPeer = await f.connect(newBob);
    const bobBrowser = await f.voice.rotate(newBob, retiredAccountPeer.generation);
    assert.notEqual(bobBrowser, bob.peerId);
    const ring = await f.db
      .selectFrom('room_rings')
      .selectAll()
      .where('id', '=', alice.callId)
      .executeTakeFirstOrThrow();
    assert.equal(ring.private_caller_browser_peer_id, browser);
    assert.equal(ring.private_recipient_browser_peer_id, bobBrowser);

    const ordinary = (await f.freshCall()).alice;
    await f.issueOrdinary(ordinary);
    assert.equal(await f.owner.begin(ordinary, operation), null);
    assert.equal((await f.owner.canonicalSeat(ordinary.roomId, ordinary.peerId))?.peer_id, ordinary.peerId);
  }
);

test('a sweep that overlaps a browser rotation does not undo its confirmed retirement', { skip }, async (t) => {
  const f = await setup(t);
  const { alice } = await f.freshCall();
  const { generation } = await f.connect(alice);
  const row = await f.voice.lookup(alice.callId, alice.accountId);
  assert.ok(row);
  // The sweep read this row while it was still retiring and gets to it late.
  await f.owner.retire(row);
  await f.owner.confirmRetired(row.id);
  await f.owner.retire(row);
  assert.equal((await f.voice.lookup(alice.callId, alice.accountId))?.phase, 'retired');
  assert.equal(await f.owner.rotate(row), true);
  assert.equal(await f.voice.rotate(alice, generation), row.browser_peer_id);
});

test('only the forwarded private participant with microphone-only permission activates', { skip }, async (t) => {
  const f = await setup(t);
  const { alice, bob } = await f.freshCall();
  const { response, claims } = await f.bootstrap(alice);
  const generation = response.generation;
  await assert.rejects(f.voice.activate(bob, generation), transitionPending);
  await assert.rejects(f.voice.activate(alice, 'different-generation'), transitionPending);
  await assert.rejects(f.voice.activate({ ...alice, roomId: 'other-room' }, generation), transitionPending);
  await assert.rejects(f.voice.activate({ ...alice, peerId: 'different-peer' }, generation), transitionPending);
  await assert.rejects(f.voice.activate({ ...alice, remotePeerId: 'different-peer' }, generation), transitionPending);
  await assert.rejects(f.voice.activate({ ...alice, transportId: 'different' }, generation), transitionPending);
  await assert.rejects(f.voice.activate({ ...alice, sessionHash: 'different' }, generation), transitionPending);
  f.policy.enabled = false;
  await assert.rejects(f.voice.activate(alice, generation), transitionPending);
  f.policy.enabled = true;
  f.policy.current = false;
  await assert.rejects(f.voice.activate(alice, generation), transitionPending);
  f.policy.current = true;
  assert.equal(await f.owner.consumeForward(claims), true);
  await assert.rejects(f.voice.activate(alice, generation), transitionPending);
  const member = f.observe(alice, generation);
  const readonly = member.permission;
  assert.ok(readonly);
  member.attributes['vr.private.generation'] = 'another-generation';
  await assert.rejects(f.voice.activate(alice, generation), transitionPending);
  member.attributes['vr.private.generation'] = generation;
  member.permission = new ParticipantPermission({ canPublish: true });
  await assert.rejects(f.voice.activate(alice, generation), transitionPending);
  member.permission = readonly;

  const networkError = new Error('test SFU unavailable');
  const participant = f.sfu.participant;
  f.sfu.participant = async () => {
    throw networkError;
  };
  await assert.rejects(f.voice.activate(alice, generation), networkError);
  f.sfu.participant = participant;

  await f.db.updateTable('users').set({ calls_from: 'friends' }).where('id', '=', bob.accountId).execute();
  await assert.rejects(f.voice.activate(alice, generation), transitionPending);
  await f.db.updateTable('users').set({ calls_from: 'everyone' }).where('id', '=', bob.accountId).execute();

  const grant = f.sfu.grant;
  f.sfu.grant = async (room, peer) => {
    const granted = await grant(room, peer);
    assert.ok(granted.permission);
    granted.permission.canPublishData = true;
    return granted;
  };
  await assert.rejects(f.voice.activate(alice, generation), transitionPending);
  assert.equal((await f.voice.lookup(alice.callId, alice.accountId))?.phase, 'granting');
  f.sfu.grant = grant;
  await grant(alice.roomId, alice.peerId);
  assert.deepEqual(await f.voice.activate(alice, generation), { ok: true });
  assert.deepEqual(await f.voice.activate(alice, generation), { ok: true });
  const sid = member.sid;
  member.sid = 'PA_unrelated';
  await assert.rejects(f.voice.activate(alice, generation), transitionPending);
  member.sid = sid;
  await f.db.updateTable('users').set({ calls_from: 'friends' }).where('id', '=', bob.accountId).execute();
  await assert.rejects(f.voice.activate(alice, generation), transitionPending);
  assert.equal((await f.voice.lookup(alice.callId, alice.accountId))?.participant_sid, sid);
});

test('private seat revocation fences one helper, and reconciliation retries SFU retirement', { skip }, async (t) => {
  const f = await setup(t);
  const { alice } = await f.freshCall();
  const ordinary = { ...alice, peerId: 'c-' + randomUUID().replaceAll('-', '') };
  const allowed = await f.issueOrdinary(ordinary);
  const stored = await f.db
    .selectFrom('livekit_gate_credentials')
    .select('metadata')
    .where('id', '=', allowed.id)
    .executeTakeFirstOrThrow();
  assert.deepEqual(stored.metadata, {});
  for (const [mainRoomId, flags] of [
    ['owner-compatible-main', { ownerCompatible: true }],
    ['mixed-compatible-main', { mixedCompatible: true }]
  ] as const) {
    await f.db.insertInto('rooms').values({ id: mainRoomId, kind: 'main' }).execute();
    const admission = await f.boundary.issueCredential({
      roomId: mainRoomId,
      peerId: `browser-${randomUUID()}`,
      principal: { principalType: 'account', principalId: alice.accountId },
      ...flags
    });
    assert.equal(admission.status, 'issued');
    const recorded = await f.db
      .selectFrom('livekit_gate_credentials')
      .select('metadata')
      .where('id', '=', admission.credential.id)
      .executeTakeFirstOrThrow();
    assert.deepEqual(recorded.metadata, flags);
  }
  const { response, claims, gate } = await f.bootstrap(alice);
  assert.equal(await f.owner.consumeForward(claims), true);
  f.observe(alice, response.generation);
  await f.voice.activate(alice, response.generation);

  assert.equal(await f.voice.recoverSeat(alice.callId, 'outsider', alice.peerId), null);
  assert.equal(await f.voice.recoverSeat(alice.callId, alice.accountId, ordinary.peerId), null);
  await assert.rejects(f.voice.rotate(alice, 'wrong-generation'), transitionPending);
  assert.deepEqual(
    await f.boundary.revokePeer({
      roomId: alice.roomId,
      accountUserId: alice.accountId,
      retiringCallPeerId: alice.peerId
    }),
    {
      status: 'revoked',
      epoch: claims.pEpoch
    }
  );
  assert.equal((await f.boundary.authorizeCredential(gate)).ok, false);
  assert.equal((await f.boundary.authorizeCredential(allowed.value)).ok, true);
  assert.equal((await f.voice.lookup(alice.callId, alice.accountId))?.phase, 'retiring');
  const remove = f.sfu.remove;
  const removalFailed = new Error('test SFU removal failed');
  f.sfu.remove = async () => {
    throw removalFailed;
  };
  const reconcile = f.voice.reconcile();
  assert.equal(f.voice.reconcile(), reconcile);
  await assert.rejects(reconcile, { errors: [removalFailed] });
  assert.equal((await f.voice.lookup(alice.callId, alice.accountId))?.phase, 'retiring');
  f.sfu.remove = remove;
  await f.voice.reconcile();
  assert.equal(f.participants.has(alice.peerId), false);
  assert.equal((await f.voice.lookup(alice.callId, alice.accountId))?.phase, 'retired');
  const recovered = await f.voice.recoverSeat(alice.callId, alice.accountId, alice.peerId);
  assert.ok(recovered);
  assert.notEqual(recovered.browser_peer_id, alice.peerId);
  assert.equal(await f.voice.rotate(alice, response.generation), recovered.browser_peer_id);
  await assert.rejects(f.voice.bootstrap(alice, randomUUID(), optIn), { code: 'native_voice_ineligible' });
  assert.deepEqual(
    await f.boundary.revokePeer({
      roomId: alice.roomId,
      accountUserId: alice.accountId,
      retiringCallPeerId: alice.peerId
    }),
    {
      status: 'revoked',
      epoch: claims.pEpoch
    }
  );
  assert.equal((await f.voice.lookup(alice.callId, alice.accountId))?.phase, 'rotated');
  assert.deepEqual(
    await f.boundary.revokePeer({
      roomId: alice.roomId,
      accountUserId: alice.accountId,
      retiringCallPeerId: ordinary.peerId
    }),
    {
      status: 'revoked',
      epoch: claims.pEpoch + 1
    }
  );
  assert.equal((await f.boundary.authorizeCredential(allowed.value)).ok, false);
});

test('mixed private media checks both admitted parents and rejects a browser-only peer', { skip }, async (t) => {
  const f = await setup(t);
  const media = f.voice.media;
  assert.ok(media);
  const { alice, bob } = await f.freshCall();
  const a = await f.connect(alice);
  const intent = {
    generation: a.generation,
    operationId: randomUUID(),
    sources: ['camera' as const],
    seatToken: 'test-seat-token',
    e2ee: 1 as const
  };
  const pending = { code: 'private_media_pending' };
  const ineligible = { code: 'private_media_ineligible' };
  await assert.rejects(media.admit(alice, intent), pending);
  assert.deepEqual(await media.mapping(alice, a.generation), { ok: true, remote: null });
  f.policy.mixed = false;
  await assert.rejects(media.admit(alice, intent), ineligible);
  f.policy.mixed = true;
  const b = await f.connect(bob);
  for (const seat of [
    { ...alice, accountId: 'outsider' },
    { ...alice, roomId: 'other-room' },
    { ...alice, transportId: 'wrong' },
    { ...alice, sessionHash: 'wrong' },
    { ...alice, seatProofHash: 'wrong' }
  ])
    await assert.rejects(media.admit(seat, intent), pending);
  assert.deepEqual(await media.mapping(alice, 'wrong-generation'), { ok: true, remote: null });
  const remote = f.participants.get(bob.peerId);
  assert.ok(remote);
  f.participants.delete(bob.peerId);
  await assert.rejects(media.admit(alice, intent), pending);
  f.participants.set(bob.peerId, remote);
  remote.attributes['vr.private.peer'] = 'wrong-peer';
  await assert.rejects(media.admit(alice, intent), pending);
  remote.attributes['vr.private.peer'] = alice.peerId;
  const failed = new Error('test SFU lookup failed');
  const lookup = f.sfu.participant;
  f.sfu.participant = async () => {
    throw failed;
  };
  await assert.rejects(media.admit(alice, intent), failed);
  f.sfu.participant = lookup;
  const lease = await media.admit(alice, intent);
  assert.equal(lease.remoteGeneration, b.generation);
  assert.deepEqual(lease.sources, ['camera']);
  await f.voice.rotate(bob, b.generation);
  await assert.rejects(media.admit(alice, intent), ineligible);
  assert.deepEqual(await media.mapping(alice, a.generation), { ok: true, remote: null });

  const onlyBrowser = await f.freshCall();
  const native = await f.connect(onlyBrowser.alice);
  await f.issueOrdinary(onlyBrowser.bob);
  await assert.rejects(media.admit(onlyBrowser.alice, { ...intent, generation: native.generation }), ineligible);
  const legacy = await f.freshCall();
  const old = await f.connect(legacy.alice, false);
  await assert.rejects(media.admit(legacy.alice, { ...intent, generation: old.generation }), ineligible);
  const mixed = await f.connect(legacy.bob);
  assert.deepEqual(await media.mapping(legacy.bob, mixed.generation), { ok: true, remote: null });
});

test(
  'an expired bootstrap is removed while connected private owners survive the periodic sweep',
  { skip },
  async (t) => {
    const f = await setup(t);
    const { alice, bob } = await f.freshCall();
    const waiting = await f.bootstrap(alice);
    const connected = await f.connect(bob);
    await f.voice.reconcile();
    assert.equal((await f.voice.lookup(alice.callId, alice.accountId))?.phase, 'ready');
    assert.equal((await f.voice.lookup(bob.callId, bob.accountId))?.phase, 'active');
    await f.db
      .updateTable('private_call_owners')
      .set({ expires_at: new Date(Date.now() - 10_000) })
      .where('call_id', '=', alice.callId)
      .execute();
    const expired = await f.voice.lookup(alice.callId, alice.accountId);
    assert.ok(expired);
    assert.equal(await f.owner.prepare(expired, 'expired'), false);
    await f.voice.reconcile();
    assert.equal((await f.voice.lookup(alice.callId, alice.accountId))?.phase, 'retired');
    assert.equal((await f.voice.lookup(bob.callId, bob.accountId))?.phase, 'active');
    assert.equal((await f.boundary.authorizeCredential(waiting.gate)).ok, false);
    f.policy.enabled = false;
    const fallback = await f.voice.recoverSeat(bob.callId, bob.accountId, bob.peerId);
    assert.ok(fallback);
    assert.equal(await f.voice.rotate(bob, connected.generation), fallback.browser_peer_id);
  }
);
