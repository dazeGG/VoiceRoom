import assert from 'node:assert/strict';
import test from 'node:test';
import { Value } from 'typebox/value';
import {
  AdminOverview,
  LiveRoom,
  LiveRoomsQuery,
  RoomCall,
  RoomCallsQuery,
  SystemStats
} from '../src/contracts/admin.ts';

test('admin media fields are additive and region filters accept the two media regions', () => {
  const overview = {
    ok: true,
    live: { onlineAccounts: 0, guestConnections: 0, voicePeers: 0, voiceRooms: 0 },
    today: { day: '2026-11-30', activeAccounts: 0, newAccounts: 0, messages: 0, voiceJoins: 0, voiceMinutes: 0 },
    totals: { accounts: 0, staticRooms: 0, temporaryRooms: 0, messages: 0, weeklyActive: 0, monthlyActive: 0 },
    openReports: 0,
    livekit: true,
    version: '1.5.0',
    startedAt: 0,
    system: null
  };
  assert.ok(Value.Check(AdminOverview, overview));
  assert.ok(Value.Check(SystemStats, { ok: true, from: 0, to: 300_000, bucketSeconds: 60, samples: [] }));
  const room = { roomId: 'room', name: '', isStatic: false, avatarUrl: null, owner: null, since: null, peers: [] };
  assert.ok(Value.Check(LiveRoom, room));
  assert.ok(Value.Check(LiveRoom, { ...room, mediaRegion: 'moscow' }));
  const call = { id: 'call', roomId: 'room', roomName: null, isStatic: null, startedAt: 0, endedAt: 1, stays: [] };
  assert.ok(Value.Check(RoomCall, call));
  assert.ok(Value.Check(RoomCall, { ...call, mediaRegion: null, switched: false }));
  for (const schema of [LiveRoomsQuery, RoomCallsQuery]) {
    assert.ok(Value.Check(schema, {}));
    assert.ok(Value.Check(schema, { region: 'spb' }));
    assert.ok(Value.Check(schema, { region: 'moscow' }));
    assert.equal(Value.Check(schema, { region: 'elsewhere' }), false);
  }
});
