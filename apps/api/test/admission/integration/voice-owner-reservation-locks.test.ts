import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createPrivateCallOwnerRepository } from '../../../src/domains/admission/private-call-owner.repository.ts';
import { createVoiceOwnerRepository } from '../../../src/domains/admission/native-voice-owner.repository.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { seedVoiceCall } from '../../fixtures/voice-call.ts';

for (const kind of ['main', 'call'] as const) {
  test(
    `an in-flight ordinary credential fences ${kind} owner reservation without a room/principal deadlock`,
    { skip: !process.env.TEST_DATABASE_URL },
    async (t) => {
      const db = await createTestDatabase(t);
      t.after(db.cleanup);
      const account = 'alice',
        peer = 'c-' + 'a'.repeat(32);
      await db.pool.query(
        "INSERT INTO users (id,login,display_name,password_hash) VALUES ('alice','alice','Alice','x'),('bob','bob','Bob','x')"
      );
      const { callId, room } = await seedVoiceCall(db.pool, account, 'bob');
      const roomId = kind === 'call' ? room.id : 'main-ownership-fixture';
      if (kind === 'main') await db.pool.query("INSERT INTO rooms (id,kind) VALUES($1,'main')", [roomId]);
      const client = await db.pool.connect();
      const key = `voice-room:livekit-gate:${roomId}:account:${account}`;
      const database = kyselyOn(db.pool);
      let managed: Promise<unknown> | undefined;
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
        // Ordinary issuance holds the principal epoch row until its credential is recorded.
        await client.query(
          "INSERT INTO livekit_gate_principal_epochs(room_id,principal_type,principal_id) VALUES($1,'account',$2) ON CONFLICT(room_id,principal_type,principal_id) DO UPDATE SET updated_at=now()",
          [roomId, account]
        );
        const {
          rows: [ordinary]
        } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
        assert.ok(ordinary);
        managed =
          kind === 'main'
            ? createVoiceOwnerRepository(database).begin(
                {
                  roomId,
                  peerId: peer,
                  version: 2,
                  sessionToken: 't'.repeat(32),
                  generation: 'b'.repeat(32),
                  previousLeaseId: null,
                  operationId: randomUUID(),
                  target: 'native'
                },
                account,
                2
              )
            : createPrivateCallOwnerRepository(database).begin(
                {
                  callId,
                  roomId,
                  peerId: peer,
                  remotePeerId: 'c-' + 'b'.repeat(32),
                  accountId: account,
                  sessionHash: 'test',
                  transportId: 'c'.repeat(32),
                  seatProofHash: 'a'.repeat(64)
                },
                randomUUID()
              );
        // Observe contention rather than depending on scheduler timing.
        const deadline = Date.now() + 3_000;
        for (;;) {
          const blocked = await db.pool.query<{ waiting: boolean }>(
            "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid)) AND wait_event='advisory') AS waiting",
            [ordinary.pid]
          );
          if (blocked.rows[0]?.waiting) break;
          assert.ok(Date.now() < deadline, 'ownership must take principal lock before a room or epoch row');
          await delay(20);
        }
        await client.query(
          `INSERT INTO livekit_gate_credentials (id,room_id,peer_id,principal_type,principal_id,principal_epoch,credential_hash,expires_at)
        VALUES($1,$2,$3,'account',$4,0,$5,now()+interval '60 seconds')`,
          [randomUUID(), roomId, peer, account, 'b'.repeat(64)]
        );
        await client.query('COMMIT');
        assert.equal(await managed, null);
      } finally {
        await client.query('ROLLBACK');
        client.release();
        if (managed) await managed.catch(() => {});
      }
    }
  );
}
