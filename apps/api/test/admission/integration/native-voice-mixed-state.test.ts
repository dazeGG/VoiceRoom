import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { ParticipantInfo, ParticipantPermission, TrackSource } from 'livekit-server-sdk';
import type { NativeVoiceMediaRequest, NativeVoiceOwnerRequest } from '@voiceroom/shared/contracts/admission';
import { nativeVoiceIdentity, nativeVoiceMediaIdentity, nativeVoiceOwnerIdentity } from '@voiceroom/shared/validation';
import type { GateClaims } from '../../../src/domains/admission/gate-credential-signer.ts';
import { createNativeVoiceMediaService } from '../../../src/domains/admission/native-voice-media.service.ts';
import {
  createNativeVoiceRepository,
  leaseMediaIdentity
} from '../../../src/domains/admission/native-voice.repository.ts';
import { createNativeVoiceService } from '../../../src/domains/admission/native-voice.service.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { recordingLogger } from '../../fakes/index.ts';

const skip = !process.env.TEST_DATABASE_URL;

test('a mixed lease needs an authorized owner, a single forward and the expected SFU grant', { skip }, async (t) => {
  const { pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const repo = createNativeVoiceRepository(kyselyOn(pool));
  const caller = { accountId: 'mixed-account', authSessionHash: 'auth-hash', ip: '127.0.0.1' };
  const seat = { roomId: 'mixed-room', peerId: 'mixed-peer', sessionToken: 's'.repeat(32), generation: 'a'.repeat(32) };
  const ownerRequest: NativeVoiceOwnerRequest = {
    ...seat,
    version: 2,
    operationId: randomUUID(),
    target: 'native',
    previousLeaseId: null
  };
  const media = { region: 'spb', revision: 0 } as const;
  await pool.query("INSERT INTO rooms(id,kind) VALUES($1,'main')", [seat.roomId]);
  const before = {
    ...seat,
    version: 1,
    leaseId: randomUUID(),
    operationId: randomUUID(),
    sources: ['camera']
  } as const;
  assert.equal(await repo.media.begin({ ...before, sources: ['screen_share_audio'] }, caller.accountId), null);
  assert.equal(await repo.media.begin({ ...before, sources: ['camera'] }, caller.accountId), null);
  const owner = await repo.owners.begin(ownerRequest, caller.accountId, 2);
  assert.ok(owner);
  const request: NativeVoiceMediaRequest = { ...before, leaseId: owner.id, sources: ['camera'] };
  assert.equal(await repo.media.begin(request, caller.accountId), null);
  assert.ok(await repo.owners.prepare(owner, 'b'.repeat(64), true));
  const ownerClaims: GateClaims = {
    owner: true,
    cid: owner.id,
    room: seat.roomId,
    peer: seat.peerId,
    pId: caller.accountId,
    pType: 'account',
    pEpoch: owner.principal_epoch,
    iat: +owner.issued_at,
    exp: null
  };
  assert.ok(await repo.owners.consumeOwnerForward(ownerClaims, media));
  assert.ok(await repo.owners.claimGrant(owner, 'PA_owner'));
  assert.ok(await repo.owners.finishGrant(owner, 'PA_owner'));
  const ownerExpiry = new Date(Date.now() + 55_000);
  assert.ok(await repo.renew(owner.id, ownerExpiry, ownerExpiry));

  let enabled = false;
  let compatible = true;
  let authorized = true;
  let owns = true;
  let banned = false;
  let rawVideo = false;
  let connectedRepo = true;
  let connectedProvider = true;
  let afterSigning = () => {};
  let participant = new ParticipantInfo();
  let grantPermission = new ParticipantPermission();
  const cutoffs: string[] = [];
  const snapshots: string[] = [];
  const service = createNativeVoiceMediaService({
    admin: {
      enabled: () => enabled,
      compatible: () => compatible,
      authorized: () => authorized,
      async grant(roomId, peerId, assignment, ownerId, leaseId, sid, sources) {
        assert.deepEqual(
          [roomId, peerId, assignment, ownerId, sid, sources],
          [seat.roomId, seat.peerId, media, owner.id, 'PA_child', ['camera']]
        );
        assert.equal(leaseId, participant.attributes['vr.media.lease']);
        participant.permission = grantPermission;
        return participant;
      }
    },
    repo: () => (connectedRepo ? repo : null),
    provider: () =>
      connectedProvider
        ? {
            async mixedBootstrap({ leaseId }) {
              afterSigning();
              return {
                room: 'voice-room-mixed-room',
                ttlSeconds: 60,
                token: 'fixture',
                url: 'ws://localhost',
                gateCredentialId: leaseId,
                gateCredentialHash: leaseId.replaceAll('-', '').repeat(2)
              };
            }
          }
        : null,
    owns: () => owns,
    allowed: () => owns,
    rawVideoActive: () => rawVideo,
    ownerEligible: async () => owns,
    banned: async () => banned,
    participant: async () => participant,
    async cutoff(_roomId, alias) {
      cutoffs.push(alias);
    },
    async publish(roomId) {
      snapshots.push(roomId);
    }
  });
  assert.equal(await service.mixedEligible(seat.roomId, seat.peerId), false);
  assert.deepEqual(await service.admit(request, caller), { status: 'off' });
  enabled = true;
  compatible = false;
  assert.deepEqual(await service.admit(request, caller), { status: 'ineligible' });
  compatible = true;
  banned = true;
  assert.deepEqual(await service.admit(request, caller), { status: 'banned' });
  banned = false;
  connectedProvider = false;
  assert.deepEqual(await service.admit(request, caller), { status: 'unavailable' });
  connectedProvider = true;
  afterSigning = () => {
    rawVideo = true;
  };
  assert.deepEqual(await service.admit(request, caller), { status: 'stale' });
  rawVideo = false;
  afterSigning = () => {};
  const admitted = await service.admit(request, caller);
  assert.ok(admitted.status === 'issued');
  const child = { ...seat, version: 1, leaseId: owner.id, mediaLeaseId: admitted.admission.mediaLeaseId } as const;
  const alias = nativeVoiceMediaIdentity(seat.peerId, child.mediaLeaseId);
  const claims: GateClaims = {
    ...ownerClaims,
    cid: child.mediaLeaseId,
    mediaOwner: owner.id,
    mediaSources: ['camera']
  };
  const badClaims = { ...claims, pType: 'guest' } as const;
  assert.equal(await repo.media.window(badClaims, media), null);
  assert.equal(await repo.media.consumeForward(badClaims, media), false);
  assert.equal(await repo.media.allowsForward({ ...claims, mediaSources: [] }, media), false);
  assert.equal(await repo.media.allowsForward(claims, media), true);
  assert.ok(await repo.media.window(claims, media));
  assert.ok(await repo.media.consumeForward(claims, media));
  assert.equal(await repo.media.consumeForward(claims, media), false);

  connectedRepo = false;
  assert.deepEqual(await service.use('activate', child, caller), { status: 'unavailable' });
  await assert.rejects(service.requireMixedCompatibility(seat.roomId), /cutoff unavailable/);
  connectedRepo = true;
  owns = false;
  assert.deepEqual(await service.use('activate', child, caller), { status: 'stale' });
  owns = true;
  assert.deepEqual(await service.use('activate', { ...child, leaseId: randomUUID() }, caller), { status: 'stale' });
  enabled = false;
  assert.deepEqual(await service.use('renew', child, caller), { status: 'stale' });
  enabled = true;
  banned = true;
  assert.deepEqual(await service.use('activate', child, caller), { status: 'banned' });
  banned = false;
  rawVideo = true;
  assert.deepEqual(await service.use('activate', child, caller), { status: 'capacity' });
  rawVideo = false;
  assert.deepEqual(await service.use('renew', child, caller), { status: 'stale' });
  assert.deepEqual(await service.use('activate', child, caller), { status: 'stale' });
  participant = new ParticipantInfo({
    sid: 'PA_child',
    identity: alias,
    attributes: { 'vr.media.lease': child.mediaLeaseId, 'vr.media.owner': owner.id }
  });
  assert.deepEqual(await service.use('activate', child, caller), { status: 'stale' });
  participant.permission = new ParticipantPermission({ canSubscribe: true });
  grantPermission = new ParticipantPermission({
    canPublish: true,
    canSubscribe: true,
    canPublishSources: [TrackSource.MICROPHONE]
  });
  assert.deepEqual(await service.use('activate', child, caller), { status: 'stale' });
  assert.equal((await repo.media.byId(child.mediaLeaseId))?.phase, 'granting');
  participant.permission.canPublishSources = [TrackSource.CAMERA];
  assert.equal((await service.use('activate', child, caller)).status, 'issued');
  assert.equal((await service.use('renew', child, caller)).status, 'issued');
  assert.equal((await repo.media.recover(seat.roomId, [alias], media))[0]?.identity, alias);
  assert.equal(await service.mixedEligible(seat.roomId, seat.peerId), true);
  authorized = false;
  assert.deepEqual(await service.use('renew', child, caller), { status: 'capacity' });
  assert.equal((await repo.media.byId(child.mediaLeaseId))?.phase, 'retired');
  assert.deepEqual(cutoffs, [alias]);
  assert.deepEqual(snapshots, [seat.roomId, seat.roomId]);
  assert.equal(await repo.media.window(claims, media), null);
  assert.deepEqual(await repo.media.recover(seat.roomId, [alias], media), []);

  authorized = true;
  const missing = await repo.media.begin({ ...request, operationId: randomUUID() }, caller.accountId);
  assert.ok(missing);
  await pool.query('DELETE FROM native_voice_media_leases WHERE id=$1', [missing.id]);
  assert.equal(await repo.media.prepare(missing, 'c'.repeat(64)), false);
  const persisted = await repo.owners.lease(owner.id);
  assert.ok(persisted);
  assert.equal(leaseMediaIdentity(persisted), nativeVoiceOwnerIdentity(owner.peer_id, owner.id));
  assert.equal(await repo.retire(persisted, new Date()), true);
  await repo.owners.confirmRetired(owner.id);
  assert.equal(await repo.retire(persisted, new Date()), false);

  const companion = await repo.reserve(
    {
      id: randomUUID(),
      room_id: seat.roomId,
      account_id: caller.accountId,
      peer_id: seat.peerId,
      generation: seat.generation,
      expires_at: new Date(Date.now() + 50000)
    },
    2,
    2
  );
  assert.ok(companion);
  assert.equal(leaseMediaIdentity(companion), nativeVoiceIdentity(seat.peerId, companion.id));
  assert.equal(await repo.retire(companion, new Date()), true);
});

test(
  'raw permission is reserved durably and an uncertain SFU update retires the owner',
  { skip, timeout: 15_000 },
  async (t) => {
    const { pool, cleanup } = await createTestDatabase(t);
    const repo = createNativeVoiceRepository(kyselyOn(pool));
    const caller = { accountId: 'raw-account', authSessionHash: 'auth-hash', ip: '127.0.0.1' };
    const seat = {
      roomId: 'raw-room',
      peerId: 'raw-peer',
      sessionToken: 's'.repeat(32),
      generation: 'a'.repeat(32),
      version: 2
    } as const;
    const request = { ...seat, operationId: randomUUID(), target: 'native', previousLeaseId: null } as const;
    const media = { region: 'spb', revision: 0 } as const;
    const enteredSfu = Promise.withResolvers<void>();
    const replyFromSfu = Promise.withResolvers<void>();
    const removed: string[] = [];
    let errors = 0;
    let main = false;
    let banned = false;
    let connectedRepo = false;
    let rawCompatible = true;
    let member = new ParticipantInfo();
    const service = createNativeVoiceService({
      policy: () => ({ stage: 'receive', cap: 2, accounts: new Set(), defaultPercent: 0 }),
      repository: () => (connectedRepo ? repo : null),
      provider: () => ({
        async ownerBootstrap({ leaseId }) {
          return {
            room: 'voice-room-raw-room',
            ttlSeconds: 60,
            token: 'fixture',
            url: 'ws://localhost',
            gateCredentialId: leaseId,
            gateCredentialHash: leaseId.replaceAll('-', '').repeat(2)
          };
        },
        issueAdmission: async () => assert.fail('Only owner bootstrap is expected'),
        refreshCompanionToken: async () => null
      }),
      rosterPeer: () => ({
        accountUserId: caller.accountId,
        authSessionHash: caller.authSessionHash,
        desktop: true,
        nativeVoiceOwnerV2: true,
        nativeVoicePreference: 'on',
        nativeVoiceMixedV1: true,
        nativeVoiceReceive: true,
        gateGuestPrincipalId: '',
        sessionToken: seat.sessionToken,
        transportId: seat.generation
      }),
      mainRoom: async () => main,
      banned: async () => banned,
      roomName: (room) => `voice-room-${room}`,
      removeParticipant: async () => assert.fail('An owner is removed through the owner boundary'),
      mixed: {
        enabled: () => true,
        compatible: () => true,
        authorized: () => true,
        provider: () => null,
        grant: async () => assert.fail('A raw grant cannot create a browser participant')
      },
      rawVideo: {
        enabled: () => true,
        compatible: () => rawCompatible,
        async set(room, identity, assignment, leaseId, sid, sources) {
          assert.deepEqual(
            [room, identity, assignment, sid, sources],
            [seat.roomId, nativeVoiceOwnerIdentity(seat.peerId, leaseId), media, 'PA_raw', ['screen_share']]
          );
          assert.deepEqual((await repo.owners.byId(leaseId))?.raw_video_sources, ['screen_share']);
          enteredSfu.resolve();
          await replyFromSfu.promise;
          throw Error('SFU response lost after update');
        }
      },
      owner: {
        enabled: () => true,
        compatible: () => true,
        participant: async () => member,
        async grant() {
          member.permission = new ParticipantPermission({
            canPublish: true,
            canSubscribe: true,
            canPublishSources: [TrackSource.MICROPHONE]
          });
          return member;
        },
        async retire(_room, identity) {
          removed.push(identity);
        },
        publish: () => {}
      },
      publish: () => {},
      logger: recordingLogger,
      recordFailure: () => {
        errors++;
      }
    });
    t.after(async () => {
      replyFromSfu.resolve();
      await service.stop();
      await cleanup();
    });
    assert.deepEqual(await service.admitOwner(request, caller), { status: 'wrong_room' });
    main = true;
    banned = true;
    assert.deepEqual(await service.admitOwner(request, caller), { status: 'banned' });
    banned = false;
    assert.deepEqual(await service.admitOwner(request, caller), { status: 'unavailable' });
    assert.deepEqual(await service.ownerStatus(seat, caller), { status: 'unavailable' });
    connectedRepo = true;
    assert.deepEqual(await service.admitOwner(request, caller), { status: 'stale' });
    await pool.query("INSERT INTO rooms(id,kind) VALUES($1,'main')", [seat.roomId]);
    const issued = await service.admitOwner(request, caller);
    assert.ok(issued.status === 'issued');
    const { leaseId, identity } = issued.admission;
    const bound = { ...seat, leaseId };
    const row = await repo.owners.byId(leaseId);
    assert.ok(row);
    banned = true;
    assert.deepEqual(await service.useOwner(bound, caller, true), { status: 'banned' });
    assert.deepEqual(await service.setOwnerRawVideo({ ...bound, camera: true, screen: false }, caller), {
      status: 'banned'
    });
    assert.deepEqual(await service.downgradeOwner(bound, caller), { status: 'ineligible' });
    banned = false;
    assert.deepEqual(await service.useOwner(bound, caller, true), { status: 'stale' });
    assert.ok(
      await repo.owners.consumeOwnerForward(
        {
          owner: true,
          cid: leaseId,
          room: seat.roomId,
          peer: seat.peerId,
          pId: caller.accountId,
          pType: 'account',
          pEpoch: row.principal_epoch,
          iat: +row.issued_at,
          exp: null
        },
        media
      )
    );
    assert.deepEqual(await service.useOwner(bound, caller, true), { status: 'stale' });
    member = new ParticipantInfo({
      sid: 'PA_raw',
      identity,
      attributes: { 'vr.owner.lease': leaseId },
      permission: new ParticipantPermission({ canPublish: true })
    });
    assert.deepEqual(await service.useOwner(bound, caller, true), { status: 'stale' });
    member.permission = new ParticipantPermission({ canSubscribe: true });
    assert.equal((await service.useOwner(bound, caller, true)).status, 'issued');
    assert.equal((await service.useOwner(bound, caller, false)).status, 'issued');
    assert.equal((await service.setOwnerRawVideo({ ...bound, camera: false, screen: false }, caller)).status, 'issued');
    rawCompatible = false;
    assert.deepEqual(await service.setOwnerRawVideo({ ...bound, camera: false, screen: true }, caller), {
      status: 'capacity'
    });
    rawCompatible = true;
    const enabling = service.setOwnerRawVideo({ ...bound, camera: false, screen: true }, caller);
    await Promise.race([enteredSfu.promise, enabling.then((result) => assert.fail(result.status))]);
    try {
      assert.deepEqual(await service.setOwnerRawVideo({ ...bound, camera: true, screen: false }, caller), {
        status: 'capacity'
      });
      assert.deepEqual(
        await service.admitMedia({ ...bound, version: 1, operationId: randomUUID(), sources: ['camera'] }, caller),
        { status: 'capacity' }
      );
    } finally {
      replyFromSfu.resolve();
    }
    assert.deepEqual(await enabling, { status: 'unavailable' });
    assert.equal(errors, 1);
    assert.deepEqual(removed, [identity]);
    assert.equal((await repo.owners.byId(leaseId))?.phase, 'retired');
    assert.deepEqual(await service.useOwner(bound, caller, false), { status: 'stale' });
    const replacement = await service.admitOwner(
      { ...request, previousLeaseId: leaseId, operationId: randomUUID() },
      caller
    );
    assert.ok(replacement.status === 'issued');
    await service.stop();
    assert.deepEqual(removed, [identity, replacement.admission.identity]);
    assert.equal((await repo.owners.byId(replacement.admission.leaseId))?.phase, 'retired');
  }
);
