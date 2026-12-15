import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveClocks, restoreClocks, resumeClock } from '../../../src/realtime/call-clocks.ts';
import type { PresenceRoom, RosterPeer } from '../../../src/realtime/room-presence.ts';
import { publicPeer } from '../../../src/domains/rooms/room-views.ts';
import { fake } from '../../fakes/index.ts';

for (const kind of ['main', 'widget'] as const) {
  test(kind + ' reboot restores display clocks only to the same seat without admitting a peer', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'clocks-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const peer = fake<RosterPeer>({
      id: 'p',
      accountUserId: 'user',
      sessionToken: 'secret-token',
      joinedAt: 150,
      transport: { id: 't', connection: fake() }
    });
    const room: PresenceRoom = {
      id: 'r',
      kind,
      mediaRegion: 'moscow',
      mediaRevision: 3,
      voiceActiveSince: 100,
      peers: new Map([['p', peer]])
    };
    saveClocks(dir, [room], 200);
    assert.ok(!readFileSync(join(dir, '.call-clocks-v1'), 'utf8').includes('secret-token'));
    const current: PresenceRoom = { ...room, peers: new Map(), voiceActiveSince: null };
    const presence = { room: () => current, queueOccupancy: async () => {} };
    assert.deepEqual(await restoreClocks(dir, presence, async () => current, 300), ['r']);
    assert.equal(current.peers.size, 0);
    assert.equal(resumeClock(current, 'p', 'user', 'wrong', 310), undefined);
    assert.equal(resumeClock(current, 'p', 'other', 'secret-token', 310), undefined);
    assert.equal(current.voiceActiveSince, null);
    const displayJoinedAt = resumeClock(current, 'p', 'user', 'secret-token', 310);
    assert.equal(displayJoinedAt, 150);
    assert.equal(current.voiceActiveSince, 100);
    assert.equal(publicPeer({ ...peer, joinedAt: 310, displayJoinedAt }, 'r').joinedAt, 150);
    assert.equal(resumeClock(current, 'p', 'user', 'secret-token', 311), undefined);
    assert.deepEqual(await restoreClocks(dir, presence, async () => current, 312), []);
    saveClocks(dir, [room], 200);
    assert.deepEqual(await restoreClocks(dir, presence, async () => ({ ...current, mediaRevision: 4 }), 300), []);
    saveClocks(dir, [room], 200);
    assert.deepEqual(await restoreClocks(dir, presence, async () => current, 150000), []);
  });
}
