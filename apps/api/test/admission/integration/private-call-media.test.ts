import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { ParticipantInfo, ParticipantPermission, ServerError, TrackSource } from 'livekit-server-sdk';
import type { NativeVoiceMediaSource } from '@voiceroom/shared/contracts/admission';
import type { PrivateCallMediaAdmission } from '@voiceroom/shared/contracts/rings';
import { createCredentialBoundaryService } from '../../../src/domains/admission/credential-boundary.service.ts';
import { createGateCredentialRepository } from '../../../src/domains/admission/gate-credential.repository.ts';
import { createLiveKitCredentialProvider } from '../../../src/domains/admission/livekit-credential-provider.ts';
import {
  createPrivateCallMediaRepository,
  type PrivateCallMediaLease
} from '../../../src/domains/admission/private-call-media.repository.ts';
import { createPrivateCallMedia } from '../../../src/domains/admission/private-call-media.service.ts';
import {
  createPrivateCallOwnerRepository,
  type PrivateOwnerSeat
} from '../../../src/domains/admission/private-call-owner.repository.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { seedVoiceCall } from '../../fixtures/voice-call.ts';

const skip = !process.env.TEST_DATABASE_URL;
const stale = { code: 'private_media_stale' };
const pending = { code: 'private_media_pending' };
const sources = {
  camera: TrackSource.CAMERA,
  screen_share: TrackSource.SCREEN_SHARE,
  screen_share_audio: TrackSource.SCREEN_SHARE_AUDIO
};

async function setup(t: TestContext) {
  const { pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const db = kyselyOn(pool);
  await db
    .insertInto('users')
    .values(['alice', 'bob'].map((id) => ({ id, login: id, password_hash: 'x', calls_from: 'everyone' })))
    .execute();
  const { callId, room } = await seedVoiceCall(pool, 'alice', 'bob');
  const owners = createPrivateCallOwnerRepository(db);
  const repo = createPrivateCallMediaRepository(db);
  const boundary = createCredentialBoundaryService({
    roomStore: createGateCredentialRepository({ db }),
    secret: 'private-media-fixture-secret-at-least-32-bytes'
  });
  const credentials = createLiveKitCredentialProvider({
    boundary,
    apiKey: 'fixture-key',
    apiSecret: 'private-media-livekit-fixture-secret',
    gateUrl: 'wss://gate.example.test'
  });
  const makeSeat = (accountId: string, local: string, remote: string) => ({
    callId,
    roomId: room.id,
    peerId: 'c-' + local.repeat(32),
    remotePeerId: 'c-' + remote.repeat(32),
    accountId,
    seatToken: randomUUID(),
    sessionHash: 'session-' + accountId,
    transportId: local.repeat(32),
    seatProofHash: local.repeat(64)
  });
  const makeOwner = async (seat: ReturnType<typeof makeSeat>) => {
    const owner = await owners.begin(seat, randomUUID(), true);
    assert.ok(owner);
    const gate = boundary.signPrivateCallCredential({
      ...seat,
      leaseId: owner.id,
      epoch: owner.principal_epoch,
      issuedAt: owner.issued_at,
      expiresAt: owner.expires_at
    });
    assert.equal(await owners.prepare(owner, gate.hash), true);
    const authorization = await boundary.authorizeCredential(gate.value);
    assert.ok(authorization.ok);
    const sid = 'PA_' + seat.accountId;
    assert.equal(await owners.consumeForward(authorization.claims), true);
    assert.equal(await owners.claimGrant(owner, sid), true);
    assert.equal(await owners.finishGrant(owner, sid), true);
    const active = await owners.ownerById(owner.id);
    assert.ok(active);
    return {
      seat,
      owner: active,
      proof: { seatToken: seat.seatToken, e2ee: 1 as const, generation: owner.id.replaceAll('-', '') }
    };
  };
  const alice = await makeOwner(makeSeat('alice', 'a', 'b'));
  const bob = await makeOwner(makeSeat('bob', 'b', 'a'));
  const participants = new Map<string, ParticipantInfo>();
  const removed: string[] = [];
  const granted: NativeVoiceMediaSource[][] = [];
  const controls = { allowed: true, available: true };
  const deps: Parameters<typeof createPrivateCallMedia>[0] = {
    repo: () => (controls.available ? repo : null),
    async owners(seat, generation) {
      const local = await owners.owner(seat.callId, seat.accountId);
      if (!local || local.id.replaceAll('-', '') !== generation || local.phase !== 'active') return null;
      const remote = await owners.peerOwner(seat.callId, seat.remotePeerId);
      return remote?.phase === 'active' ? { local, remote } : null;
    },
    allowed: (local, remote) => controls.allowed && local.mixed_compatible && remote.mixed_compatible,
    owner: owners.ownerById,
    sign: credentials.privateCallBootstrap,
    async participant(_room, identity) {
      const participant = participants.get(identity);
      if (!participant) throw new ServerError('twirp', 'participant does not exist', 404, 'not_found');
      return participant;
    },
    async grant(row, sid, allowedSources) {
      const identity = [...participants.values()].find((participant) => participant.sid === sid)?.identity;
      assert.ok(identity);
      const participant = participants.get(identity);
      assert.ok(participant);
      assert.deepEqual(participant.permission?.canPublishSources, []);
      assert.equal(identity.endsWith(row.id.replaceAll('-', '')), true);
      assert.ok(participant.permission);
      granted.push(allowedSources);
      participant.permission.canPublish = true;
      participant.permission.canPublishSources = allowedSources.map((source) => sources[source]);
      return participant;
    },
    async remove(roomId, identity) {
      assert.equal(roomId, room.id);
      removed.push(identity);
      participants.delete(identity);
    }
  };
  const media = createPrivateCallMedia(deps);
  function request(side: typeof alice, chosen: NativeVoiceMediaSource[]) {
    return { ...side.proof, operationId: randomUUID(), sources: chosen };
  }
  function useBody(side: typeof alice, admission: PrivateCallMediaAdmission) {
    return { ...side.proof, mediaLeaseId: admission.mediaLeaseId };
  }
  async function claims(admission: PrivateCallMediaAdmission) {
    const credential = new URL(admission.url).searchParams.get('vr_gate_credential');
    assert.ok(credential);
    const authorization = await boundary.authorizeCredential(credential);
    assert.ok(authorization.ok);
    return authorization.claims;
  }
  function attach(admission: PrivateCallMediaAdmission, side = alice, remote = bob) {
    const participant = new ParticipantInfo({
      sid: 'PA_' + randomUUID(),
      identity: admission.identity,
      attributes: {
        'vr.media.lease': admission.mediaLeaseId,
        'vr.media.owner': side.owner.id,
        'vr.private.call': callId,
        'vr.private.peer': remote.seat.peerId,
        'vr.private.remote-owner': remote.owner.id
      },
      permission: new ParticipantPermission({ canSubscribe: true })
    });
    participants.set(admission.identity, participant);
    return participant;
  }
  async function forward(admission: PrivateCallMediaAdmission) {
    const bound = await claims(admission);
    assert.equal(await repo.allowsForward(bound), true);
    assert.equal(await repo.consumeForward(bound), true);
    return bound;
  }
  return {
    db,
    alice,
    bob,
    repo,
    media,
    deps,
    controls,
    participants,
    granted,
    removed,
    request,
    useBody,
    claims,
    attach,
    forward
  };
}

test(
  'a private media companion has a one-shot bootstrap and a renewable, revocable source grant',
  { skip },
  async (t) => {
    const f = await setup(t);
    const { alice, bob, media, repo } = f;
    const body = f.request(alice, ['screen_share_audio', 'camera', 'screen_share']);
    const admission = await media.admit(alice.seat, body);
    const lease = f.useBody(alice, admission);
    assert.deepEqual(admission.sources, ['camera', 'screen_share', 'screen_share_audio']);
    assert.equal(admission.localPeer, alice.seat.peerId);
    assert.equal(admission.remotePeer, bob.seat.peerId);
    assert.equal(admission.remoteGeneration, bob.proof.generation);
    assert.deepEqual(await media.admit(alice.seat, body), admission);
    await assert.rejects(media.admit(alice.seat, { ...body, sources: ['camera'] }), stale);
    await assert.rejects(media.admit(alice.seat, f.request(alice, ['camera'])), stale);
    await assert.rejects(media.use('activate', alice.seat, lease), pending);
    await assert.rejects(media.use('renew', alice.seat, lease), stale);
    assert.deepEqual(await media.mapping(bob.seat, bob.proof.generation), { ok: true, remote: null });
    assert.deepEqual(await repo.recover(alice.seat.roomId, []), []);
    assert.deepEqual(await repo.recover(alice.seat.roomId, [admission.identity]), []);

    const claims = await f.claims(admission);
    assert.deepEqual(await repo.window(claims), { expiresAt: admission.expiresAt, deadline: admission.expiresAt });
    const wrongSources = { ...claims, mediaSources: ['camera'] as const };
    assert.equal(await repo.allowsForward(wrongSources), false);
    assert.equal(await repo.consumeForward(wrongSources), false);
    assert.equal(await repo.window(wrongSources), undefined);
    const attempts = await Promise.all([repo.consumeForward(claims), repo.consumeForward(claims)]);
    assert.deepEqual(attempts.sort(), [false, true]);
    assert.equal(await repo.allowsForward(claims), false);
    assert.deepEqual(await repo.recover(alice.seat.roomId, ['unbound', admission.identity]), [
      {
        id: admission.mediaLeaseId,
        identity: admission.identity,
        expiresAt: admission.expiresAt,
        deadline: admission.expiresAt
      }
    ]);
    await assert.rejects(media.use('activate', alice.seat, lease), pending);

    const member = f.attach(admission);
    assert.equal(member.permission?.canPublish, false);
    const activation = await media.use('activate', alice.seat, lease);
    assert.equal(activation.mediaLeaseId, admission.mediaLeaseId);
    assert.deepEqual(f.granted, [admission.sources]);
    assert.equal(member.permission?.canPublishData, false);
    assert.equal(member.permission?.canUpdateMetadata, false);
    assert.deepEqual(await media.mapping(bob.seat, bob.proof.generation), {
      ok: true,
      remote: {
        identity: admission.identity,
        mediaLeaseId: admission.mediaLeaseId,
        sources: admission.sources,
        expiresAt: activation.expiresAt,
        generation: alice.proof.generation,
        remoteGeneration: bob.proof.generation
      }
    });
    const renewed = await media.use('renew', alice.seat, lease);
    assert.ok(renewed.expiresAt >= activation.expiresAt);
    const repeated = await media.use('activate', alice.seat, lease);
    assert.ok(repeated.expiresAt >= renewed.expiresAt);
    assert.equal(f.granted.length, 1, 'repeated activation leaves the SFU grant alone');

    await assert.rejects(media.use('retire', bob.seat, f.useBody(bob, admission)), stale);
    await media.use('retire', alice.seat, lease);
    await media.use('retire', alice.seat, lease);
    assert.deepEqual(f.removed, [admission.identity]);
    assert.deepEqual(await media.mapping(bob.seat, bob.proof.generation), { ok: true, remote: null });
    assert.equal(await repo.window(claims), null);
    await assert.rejects(media.admit(alice.seat, body), stale);
    await assert.rejects(media.use('renew', alice.seat, lease), stale);

    const view = await media.admit(bob.seat, f.request(bob, []));
    await f.forward(view);
    const receiver = f.attach(view, bob, alice);
    await media.use('activate', bob.seat, f.useBody(bob, view));
    assert.equal(receiver.permission?.canPublish, false);
    assert.equal(f.granted.length, 1, 'empty source set preserves the read-only SFU grant');
    await media.drain(alice.owner.id);
    assert.deepEqual(f.removed, [admission.identity, view.identity], 'either parent can drain the shared call media');
  }
);

test('stale private media admission and invalid sources cannot create a usable lease', { skip }, async (t) => {
  const f = await setup(t);
  const { alice, bob, media, repo, db } = f;
  const body = f.request(alice, ['camera']);
  await assert.rejects(media.admit(alice.seat, { ...body, generation: '0'.repeat(32) }), pending);
  assert.deepEqual(await media.mapping(alice.seat, '0'.repeat(32)), { ok: true, remote: null });
  await assert.rejects(media.admit(alice.seat, { ...body, sources: ['camera', 'camera'] }), {
    code: 'private_media_sources'
  });
  await assert.rejects(media.admit(alice.seat, { ...body, sources: ['screen_share_audio'] }), {
    code: 'private_media_sources'
  });
  f.controls.available = false;
  await assert.rejects(media.admit(alice.seat, body), stale);
  await media.sweep();
  f.controls.available = true;
  f.controls.allowed = false;
  await assert.rejects(media.admit(alice.seat, body), stale);
  const [unprepared] = await repo.forOwner(alice.owner.id);
  assert.ok(unprepared);
  assert.equal(unprepared.phase, 'preparing');
  f.controls.allowed = true;
  await media.sweep();
  assert.deepEqual(f.removed, [], 'an unexpired preparing lease remains eligible to replay');
  await db
    .updateTable('private_call_media_leases')
    .set({ bootstrap_expires_at: new Date(0), expires_at: new Date(0) })
    .where('id', '=', unprepared.id)
    .execute();
  assert.equal(await repo.prepare(unprepared, 'c'.repeat(64)), false);
  await assert.rejects(media.admit(alice.seat, body), stale);
  await media.sweep();
  assert.equal((await repo.byId(unprepared.id))?.phase, 'retired');

  const prepare = repo.prepare;
  t.mock.method(repo, 'prepare', async (row: PrivateCallMediaLease, hash: string) => {
    assert.ok(await prepare(row, hash));
    await db
      .updateTable('livekit_gate_credentials')
      .set({ revoked_at: new Date() })
      .where('id', '=', bob.owner.id)
      .execute();
    return true;
  });
  await assert.rejects(media.admit(alice.seat, f.request(alice, ['camera'])), stale);
  await media.sweep();
  assert.equal((await repo.forOwner(alice.owner.id)).length, 0, 'parent revocation strands no ready child');
  await db.updateTable('private_call_owners').set({ phase: 'retiring' }).where('id', '=', bob.owner.id).execute();
  assert.equal(await repo.begin(alice.owner, bob.owner, randomUUID(), []), null);
});

test('private media rejects unauthorized activation and retries a failed publisher removal', { skip }, async (t) => {
  const f = await setup(t);
  const { alice, bob, media, repo, db } = f;
  const admission = await media.admit(alice.seat, f.request(alice, ['camera']));
  const lease = f.useBody(alice, admission);
  const claims = await f.forward(admission);
  const { call: _call, ...withoutCall } = claims;
  const { mediaSources: _sources, ...withoutSources } = claims;
  for (const invalid of [
    withoutCall,
    { ...claims, pType: 'guest' as const },
    { ...claims, privateCall: 'invalid' },
    { ...claims, cid: 'invalid' },
    { ...claims, mediaOwner: 'invalid' },
    { ...claims, remoteOwner: 'invalid' },
    withoutSources
  ]) {
    assert.equal(await repo.allowsForward(invalid), false);
    assert.equal(await repo.consumeForward(invalid), false);
    assert.equal(await repo.window(invalid), null);
  }
  for (const incorrectSeat of [
    { ...alice.seat, callId: randomUUID() },
    { ...alice.seat, roomId: 'other-room' },
    { ...alice.seat, accountId: bob.seat.accountId },
    { ...alice.seat, peerId: bob.seat.peerId }
  ] satisfies PrivateOwnerSeat[]) {
    await assert.rejects(media.use('activate', incorrectSeat, lease), stale);
  }
  await assert.rejects(media.use('activate', alice.seat, { ...lease, generation: '0'.repeat(32) }), stale);
  await assert.rejects(media.use('activate', alice.seat, { ...lease, mediaLeaseId: randomUUID() }), stale);
  const probe = t.mock.method(f.deps, 'participant', async () => {
    throw new ServerError('twirp', 'proxy is unavailable', 503, 'unavailable');
  });
  await assert.rejects(media.use('activate', alice.seat, lease), { status: 503 });
  probe.mock.restore();
  const member = f.attach(admission);
  member.attributes['vr.private.remote-owner'] = alice.owner.id;
  await assert.rejects(media.use('activate', alice.seat, lease), stale);
  assert.deepEqual(f.granted, []);
  member.attributes['vr.private.remote-owner'] = bob.owner.id;
  assert.ok(member.permission);
  member.permission.canPublish = true;
  await assert.rejects(media.use('activate', alice.seat, lease), stale);
  member.permission.canPublish = false;

  const grant = f.deps.grant.bind(f.deps);
  t.mock.method(f.deps, 'grant', async (...args: Parameters<typeof grant>) => {
    const participant = await grant(...args);
    assert.ok(participant.permission);
    participant.permission.canPublishData = true;
    return participant;
  });
  const removal = t.mock.method(f.deps, 'remove', async () => {
    throw new Error('SFU removal unavailable');
  });
  await assert.rejects(media.use('activate', alice.seat, lease), /SFU removal unavailable/);
  const row = await repo.byId(admission.mediaLeaseId);
  assert.ok(row);
  assert.equal(row.phase, 'retiring');
  assert.equal(await repo.grant(row, member.sid, true), false);
  assert.equal(await repo.renew(row), null);
  assert.equal(await repo.window(claims), null);
  assert.equal(await repo.consumeForward(claims), false);
  await assert.rejects(media.admit(alice.seat, f.request(alice, ['camera'])), stale);
  assert.deepEqual(await media.mapping(bob.seat, bob.proof.generation), { ok: true, remote: null });
  removal.mock.restore();
  await media.sweep();
  assert.deepEqual(f.removed, [admission.identity]);
  assert.equal((await repo.byId(row.id))?.phase, 'retired');

  const next = await media.admit(alice.seat, f.request(alice, ['camera']));
  const nextClaims = await f.forward(next);
  await db.updateTable('users').set({ calls_from: 'friends' }).where('id', '=', 'bob').execute();
  assert.deepEqual(await repo.recover(alice.seat.roomId, [next.identity]), []);
  assert.equal(await repo.window(nextClaims), null);
  await media.sweep();
  assert.equal((await repo.byId(next.mediaLeaseId))?.phase, 'retired');
});
