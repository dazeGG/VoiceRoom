import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import test from 'node:test';
import type { NativeVoiceOwnerRequest } from '@voiceroom/shared/contracts/admission';
import type { GateClaims } from '../../../src/domains/admission/gate-credential-signer.ts';
import { createVoiceOwnerRepository } from '../../../src/domains/admission/native-voice-owner.repository.ts';
import { createNativeVoiceRepository } from '../../../src/domains/admission/native-voice.repository.ts';
import { nativeVoiceOwnerIdentity } from '@voiceroom/shared/validation';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { createTestDatabase } from '../../db-harness.ts';

test(
  'durable ownership survives concurrent starts, interrupted grants and retry of a partial retirement',
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const db = await createTestDatabase(t);
    t.after(() => db.cleanup());
    const fresh = () => createVoiceOwnerRepository(kyselyOn(db.pool));
    const all = createNativeVoiceRepository(kyselyOn(db.pool));
    const account = 'fixture-account';
    const room = 'managed-room';
    await db.pool.query("INSERT INTO rooms(id,kind) VALUES($1,'main')", [room]);
    const request: NativeVoiceOwnerRequest = {
      roomId: room,
      peerId: 'fixture-peer',
      version: 2,
      target: 'browser',
      operationId: randomUUID(),
      previousLeaseId: null,
      generation: 'b'.repeat(32),
      sessionToken: 't'.repeat(32)
    };
    for (const id of ['abandoned-a', 'abandoned-b']) {
      await db.pool.query("INSERT INTO rooms(id,kind) VALUES($1,'main')", [id]);
      assert.ok(await fresh().begin({ ...request, roomId: id }, account, 2));
    }
    const companion = {
      id: randomUUID(),
      room_id: room,
      peer_id: 'alternate',
      generation: request.generation,
      account_id: account,
      expires_at: new Date(Date.now() + 60_000)
    };
    assert.equal(await all.reserve(companion, 2, 2), null);
    assert.equal(await fresh().begin(request, account, 2), null);
    await db.pool.query(
      "UPDATE native_voice_owner_transfers SET bootstrap_expires_at=now()-interval '1 second' WHERE account_id=$1",
      [account]
    );
    const raced = await Promise.all(
      [request, { ...request, operationId: randomUUID() }].map((body) => fresh().begin(body, account, 2))
    );
    assert.equal(raced.filter(Boolean).length, 1);
    const first = raced.find((row) => !!row);
    assert.ok(first);
    const hash = (id: string) => createHash('sha256').update(id).digest('hex');
    assert.ok(await fresh().prepare(first, hash(first.id)));
    assert.equal((await fresh().begin({ ...request, operationId: first.operation_id }, account, 2))?.id, first.id);
    const claims: GateClaims = {
      owner: true,
      cid: first.id,
      room,
      peer: request.peerId,
      pId: account,
      pType: 'account',
      pEpoch: 0,
      iat: +first.issued_at,
      exp: null
    };
    const media = { region: 'spb', revision: 0 } as const;
    assert.equal(await fresh().claimGrant(first, 'PA_old'), false);
    assert.deepEqual(
      (
        await Promise.all([fresh().consumeOwnerForward(claims, media), fresh().consumeOwnerForward(claims, media)])
      ).sort(),
      [false, true]
    );
    await db.pool.query(
      "INSERT INTO users (id,login,display_name,password_hash) VALUES ('moderator','moderator','Moderator','x')"
    );
    await db.pool.query(
      "INSERT INTO room_server_mutes (room_id,principal_type,principal_id,muted_by) VALUES($1,'account',$2,'moderator')",
      [room, account]
    );
    assert.equal(await fresh().claimGrant(first, 'PA_old'), false);
    assert.equal(await fresh().ownerWindow(claims, media), null);
    assert.equal(await all.extend(first.id, new Date(Date.now() + 5000)), false);
    assert.equal(await all.renew(first.id, new Date(Date.now() + 60_000), new Date(Date.now() + 5000)), null);
    assert.deepEqual(
      await all.recover(
        room,
        [nativeVoiceOwnerIdentity(request.peerId, first.id)],
        new AbortController().signal,
        media
      ),
      []
    );
    await db.pool.query('DELETE FROM room_server_mutes WHERE room_id=$1', [room]);
    assert.equal(await fresh().claimGrant(first, 'PA_old'), true);
    // A new API process can reconcile the observed SID, never re-dispatch the
    // uncertain grant. A different SID cannot complete the operation.
    assert.equal(await fresh().claimGrant(first, 'PA_old'), false);
    assert.equal(await fresh().finishGrant(first, 'PA_different'), false);
    assert.equal(await fresh().finishGrant(first, 'PA_old'), true);
    const initialMapping = await fresh().mapping(room);
    assert.equal(initialMapping?.owners.length, 1);
    const next = { ...request, target: 'native' as const, previousLeaseId: first.id, operationId: randomUUID() };
    const second = await fresh().begin(next, account, 2);
    assert.ok(second);
    assert.equal((await fresh().byId(first.id))?.phase, 'retiring');
    assert.equal(await fresh().ownerWindow(claims, media), null);
    const removedMapping = await fresh().mapping(room);
    assert.deepEqual(removedMapping?.owners, []);
    assert.ok((removedMapping?.revision ?? 0) > (initialMapping?.revision ?? 0));
    assert.equal(await fresh().prepare(second, hash(second.id)), false);
    assert.equal(await fresh().begin({ ...next, operationId: randomUUID() }, account, 2), null);
    assert.equal((await fresh().begin(next, account, 2))?.id, second.id);
    await fresh().confirmRetired(first.id);
    assert.ok(await fresh().prepare(second, hash(second.id)));
    const newer = { ...claims, cid: second.id, iat: +second.issued_at };
    assert.ok(await fresh().consumeOwnerForward(newer, media));
    assert.ok(await fresh().claimGrant(second, 'PA_new'));
    assert.ok(await fresh().finishGrant(second, 'PA_new'));
    // Simulate expiry while the API is offline. Its first recovered snapshot
    // excludes the expired identity and persists a new mapping revision.
    assert.equal(
      await fresh().startLegacy(room, {
        id: first.id,
        accountId: account,
        peerId: request.peerId,
        current: () => true
      }),
      'stale'
    );
    assert.equal((await fresh().byId(second.id))?.phase, 'active');
    const live = await fresh().mapping(room);
    assert.equal(live?.owners.length, 1);
    await db.pool.query("UPDATE native_voice_leases SET valid_until=now()-interval '1 second' WHERE id=$1", [
      second.id
    ]);
    const expired = await fresh().mapping(room);
    assert.deepEqual(expired?.owners, []);
    assert.ok((expired?.revision ?? 0) > (live?.revision ?? 0));
    assert.equal((await fresh().byId(second.id))?.phase, 'retiring');
    await db.pool.query("UPDATE rooms SET media_revision=1,media_region='moscow' WHERE id=$1", [room]);
    assert.equal(await fresh().eligible(room, 'fresh-peer'), false);
    assert.equal(await fresh().begin({ ...request, operationId: randomUUID() }, account, 2), null);
    const pending = await fresh().startLegacy(room);
    assert.ok(pending && pending !== 'stale');
    await assert.rejects(fresh().finishLegacy(room, pending.revision), /pending/);
    await fresh().confirmRetired(second.id);
    await fresh().finishLegacy(room, pending.revision);
    assert.equal(await fresh().eligible(room, 'fresh-peer'), false);
    assert.equal(
      await fresh().begin({ ...next, previousLeaseId: second.id, operationId: randomUUID() }, account, 2),
      null
    );
  }
);
