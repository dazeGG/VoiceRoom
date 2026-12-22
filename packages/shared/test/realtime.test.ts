import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_VISIBLE_ROOM_PEERS,
  TYPING_ACTIVITIES,
  TYPING_NOTICE_INTERVAL_MS,
  TYPING_NOTICE_TTL_MS,
  parseClientEnvelope,
  parseServerFrame,
  buildServerEnvelope,
  buildServerErrorEnvelope,
  toRoomPeerSummary,
  buildRoomRealtimeSummary,
  validateClientCommand
} from '../src/realtime.ts';
import { defined } from './helpers/assert-defined.ts';

test('native voice snapshots add a versioned capability and mapping to the existing roster', () => {
  const roomId = 'room-0001';
  const peerId = 'peer-0001';
  const legacy = {
    roomId,
    room: { roomId, avatarUrl: null, createdAt: 1, isStatic: true, name: 'Room', peers: 0, relationship: 'member' },
    peers: [],
    recentMessages: [],
    voiceActiveSince: null,
    mode: 'active'
  };
  assert.equal(parseServerFrame({ type: 'room.snapshot', payload: legacy }).ok, true);
  const nativeVoice = { version: 1, stage: 'internal-join', generation: 'a'.repeat(32) };
  const nativeVoiceCompanions = { version: 1, companions: [{ peerId, identity: `${peerId}#voice.${'c'.repeat(32)}` }] };
  const active = { ...legacy, nativeVoice, nativeVoiceCompanions };
  const decoded = parseServerFrame({ type: 'room.snapshot', payload: active });
  assert.ok(decoded.ok && decoded.frame.type === 'room.snapshot');
  assert.deepEqual(decoded.frame.payload.nativeVoice, nativeVoice);
  const receive = { ...nativeVoice, stage: 'receive' };
  const receiveSnapshot = parseServerFrame({
    type: 'room.snapshot',
    payload: { ...active, nativeVoice: receive }
  });
  assert.ok(receiveSnapshot.ok && receiveSnapshot.frame.type === 'room.snapshot');
  assert.deepEqual(receiveSnapshot.frame.payload.nativeVoice, receive);
  for (const defaultEnabled of [true, false]) {
    const frame = { type: 'room.snapshot', payload: { ...active, nativeVoice: { ...receive, defaultEnabled } } };
    assert.deepEqual(parseServerFrame(frame), { ok: true, frame });
  }
  assert.equal(
    parseServerFrame({
      type: 'room.snapshot',
      payload: { ...active, nativeVoice: { ...receive, defaultEnabled: 'true' } }
    }).ok,
    false
  );
  const future = { ...receive, stage: 'duplex-default' };
  const futureSnapshot = parseServerFrame({
    type: 'room.snapshot',
    id: 'recovery-ack',
    payload: { ...active, nativeVoice: future }
  });
  assert.deepEqual(futureSnapshot, {
    ok: true,
    frame: {
      type: 'room.snapshot',
      id: 'recovery-ack',
      payload: { ...active, nativeVoice: { ...future, stage: 'off' } }
    }
  });
  assert.equal(future.stage, 'duplex-default');
  assert.deepEqual(decoded.frame.payload.nativeVoiceCompanions, nativeVoiceCompanions);
  assert.equal(
    parseServerFrame({
      type: 'room.snapshot',
      payload: { ...active, nativeVoice: { ...nativeVoice, version: 2 } }
    }).ok,
    false
  );
  assert.equal(
    parseServerFrame({
      type: 'room.companions.updated',
      payload: { roomId, ...nativeVoiceCompanions }
    }).ok,
    true
  );
});

test('a leave frame accepts bounded relief outcomes and still accepts legacy leave', () => {
  const target = { roomId: 'abcdefghij', peerId: 'peer-0001', sessionToken: 't'.repeat(32) };
  const legacy = { type: 'room.leave', payload: target };
  assert.deepEqual(validateClientCommand(legacy), { ok: true, envelope: legacy });
  const outcome = { id: 'e2f04f3a-1fcc-4b2b-889c-09e4a9fa6970', kind: 'screen', outcome: 'applied' };
  const modern = { type: 'room.leave', payload: { ...target, relief: [outcome] } };
  assert.deepEqual(validateClientCommand(modern), { ok: true, envelope: modern });
  assert.equal(
    validateClientCommand({ ...modern, payload: { ...target, relief: [{ ...outcome, id: 'bad' }] } }).ok,
    false
  );
});

test('native voice policy updates carry only revocation for a specific room generation', () => {
  const frame = buildServerEnvelope('room.native_voice.updated', {
    roomId: 'room-0001',
    version: 1,
    stage: 'off',
    generation: 'a'.repeat(32)
  });
  assert.deepEqual(parseServerFrame(frame), { ok: true, frame });
  assert.equal(parseServerFrame({ ...frame, payload: { ...frame.payload, stage: 'receive' } }).ok, false);
});

test('native voice preference and lifecycle telemetry extend legacy commands with bounded values', () => {
  const target = { roomId: 'abcdefghij', peerId: 'peer-0001', sessionToken: 't'.repeat(32) };
  const join = { ...target, name: 'Alice', nativeVoiceReceive: true };
  for (const nativeVoicePreference of ['default', 'on', 'off']) {
    assert.equal(validateClientCommand({ type: 'room.join', payload: { ...join, nativeVoicePreference } }).ok, true);
  }
  assert.equal(
    validateClientCommand({ type: 'room.join', payload: { ...join, nativeVoicePreference: 'yes' } }).ok,
    false
  );
  const telemetry = { started: true, handedOff: true, fallback: 'helper_fault' };
  const leave = { type: 'room.leave', payload: { ...target, nativeVoice: telemetry } };
  assert.deepEqual(validateClientCommand(leave), { ok: true, envelope: leave });
  const poll = {
    type: 'room.voice.report',
    payload: {
      ...target,
      rttMs: null,
      jitterBufferMs: null,
      uplink: { packets: 0, lost: 0 },
      transport: null,
      heard: []
    }
  };
  assert.equal(validateClientCommand(poll).ok, true);
  const modern = { ...poll, payload: { ...poll.payload, nativeVoice: telemetry } };
  assert.deepEqual(validateClientCommand(modern), { ok: true, envelope: modern });
  for (const fallback of ['admission_unreachable', 'renewal_unreachable']) {
    const unreachable = { ...poll, payload: { ...poll.payload, nativeVoice: { fallback } } };
    assert.deepEqual(validateClientCommand(unreachable), { ok: true, envelope: unreachable });
  }
  for (const nativeVoice of [{ fallback: 'arbitrary-helper-message' }, { started: false }, { handedOff: 1 }]) {
    assert.equal(validateClientCommand({ ...poll, payload: { ...poll.payload, nativeVoice } }).ok, false);
    assert.equal(validateClientCommand({ ...leave, payload: { ...target, nativeVoice } }).ok, false);
  }
});

test('a native fallback cause or code this build does not know never refuses the frame', () => {
  const target = { roomId: 'abcdefghij', peerId: 'peer-0001', sessionToken: 'a'.repeat(32) };
  const nativeVoice = { fallback: 'update_failed', cause: 'a_later_cause', code: 'later-code' };
  const leave = { type: 'room.leave', payload: { ...target, nativeVoice } };
  assert.deepEqual(validateClientCommand(leave), { ok: true, envelope: leave });
  // A field added later is stripped, which is why the causes travel beside `fallback`.
  const later = validateClientCommand({
    ...leave,
    payload: { ...target, nativeVoice: { ...nativeVoice, somethingNew: 1 } }
  });
  assert.deepEqual(later, { ok: true, envelope: leave });
  for (const refused of [{ cause: 'Free text message' }, { code: 'path\\to\\device' }]) {
    const payload = { ...target, nativeVoice: { ...nativeVoice, ...refused } };
    assert.equal(validateClientCommand({ ...leave, payload }).ok, false);
  }
});

test('voice polls accept optional Electron memory with a bounded set of process types', () => {
  const payload = {
    roomId: 'abcdefghij',
    peerId: 'peer-0001',
    sessionToken: 't'.repeat(32),
    rttMs: null,
    jitterBufferMs: null,
    uplink: { packets: 0, lost: 0 },
    transport: null,
    heard: []
  };
  const legacy = { type: 'room.voice.report', payload };
  assert.deepEqual(validateClientCommand(legacy), { ok: true, envelope: legacy });
  for (const memory of [{ totalMb: 0 }, { totalMb: 500.5, byType: { Browser: 300, GPU: 0 } }]) {
    const report = { ...legacy, payload: { ...payload, memory } };
    assert.deepEqual(validateClientCommand(report), { ok: true, envelope: report });
  }
  for (const memory of [
    { totalMb: '500' },
    { totalMb: Infinity },
    { totalMb: -5 },
    { totalMb: 1e9 },
    { totalMb: 100, byType: { GPU: NaN } },
    { totalMb: 100, byType: { Tab: -5 } },
    { totalMb: 100, byType: { 'arbitrary process name': 5 } },
    { totalMb: 100, byType: [] }
  ]) {
    assert.equal(validateClientCommand({ ...legacy, payload: { ...payload, memory } }).ok, false);
  }
});

test('voice joins accept a random installation UUID independently of the guest id', () => {
  const join = { roomId: 'abcdefghij', peerId: 'peer-0001', sessionToken: 't'.repeat(32), name: 'Alice' };
  const clientId = '123e4567-e89b-12d3-a456-426614174000';
  assert.equal(validateClientCommand({ type: 'room.join', payload: join }).ok, true, 'older clients remain valid');
  assert.equal(validateClientCommand({ type: 'room.join', payload: { ...join, clientId } }).ok, true);
  for (const bad of ['', 'hardware-id', 42, null, `${clientId}x`]) {
    assert.equal(validateClientCommand({ type: 'room.join', payload: { ...join, clientId: bad } }).ok, false);
  }
  const desktopJoin = { type: 'room.join', payload: { ...join, desktopVersion: '2.3.4-beta.1' } };
  assert.deepEqual(validateClientCommand(desktopJoin), { ok: true, envelope: desktopJoin });
  assert.equal(validateClientCommand({ ...desktopJoin, payload: { ...join, desktopVersion: 'unknown' } }).ok, false);
});

test('typing notices name a room or a user and carry nothing the server trusts', () => {
  assert.ok(TYPING_NOTICE_TTL_MS > TYPING_NOTICE_INTERVAL_MS, 'a repeated notice arrives before the last one expires');

  assert.equal(validateClientCommand({ type: 'room.chat.typing', payload: { roomId: 'abcdefghij' } }).ok, true);
  assert.deepEqual(validateClientCommand({ type: 'room.chat.typing', payload: {} }), {
    ok: false,
    code: 'invalid_room_id'
  });

  const userId = '123e4567-e89b-12d3-a456-426614174000';
  assert.equal(validateClientCommand({ type: 'dm.typing', payload: { userId } }).ok, true);
  for (const bad of [undefined, '', 'bob', 42, `${userId}x`]) {
    assert.deepEqual(validateClientCommand({ type: 'dm.typing', payload: { userId: bad } }), {
      ok: false,
      code: 'invalid_user_id'
    });
  }
});

test('a typing notice says whether the person types or picks an emoji, and means typing when it does not say', () => {
  assert.deepEqual([...TYPING_ACTIVITIES], ['typing', 'emoji']);
  const plain = validateClientCommand({ type: 'room.chat.typing', payload: { roomId: 'abcdefghij' } });
  assert.deepEqual(plain, { ok: true, envelope: { type: 'room.chat.typing', payload: { roomId: 'abcdefghij' } } });
  for (const bad of ['', 'Emoji', 'recording', 1, {}, null]) {
    assert.deepEqual(
      validateClientCommand({ type: 'room.chat.typing', payload: { roomId: 'abcdefghij', activity: bad } }),
      {
        ok: false,
        code: 'invalid_typing_activity'
      }
    );
  }

  const userId = '123e4567-e89b-12d3-a456-426614174000';
  assert.equal(
    validateClientCommand({ type: 'room.chat.typing', payload: { roomId: 'abcdefghij', activity: 'emoji' } }).ok,
    true
  );
  assert.equal(validateClientCommand({ type: 'dm.typing', payload: { userId, activity: 'typing' } }).ok, true);
  assert.deepEqual(
    validateClientCommand({ type: 'room.chat.typing', payload: { roomId: 'abcdefghij', activity: 'recording' } }),
    { ok: false, code: 'invalid_typing_activity' }
  );
  assert.deepEqual(validateClientCommand({ type: 'dm.typing', payload: { userId, activity: 42 } }), {
    ok: false,
    code: 'invalid_typing_activity'
  });
});

test('a media request names the voice session and whether it is a screen share or a camera', () => {
  const target = { roomId: 'abcdefghij', peerId: 'peer-0001', sessionToken: 't'.repeat(32) };
  assert.equal(validateClientCommand({ type: 'room.media.request', payload: { ...target, kind: 'screen' } }).ok, true);
  assert.equal(validateClientCommand({ type: 'room.media.request', payload: { ...target, kind: 'camera' } }).ok, true);
  assert.deepEqual(validateClientCommand({ type: 'room.media.request', payload: { ...target, kind: 'microphone' } }), {
    ok: false,
    code: 'invalid_media_kind'
  });
  assert.deepEqual(
    validateClientCommand({ type: 'room.media.request', payload: { roomId: 'abcdefghij', kind: 'screen' } }),
    {
      ok: false,
      code: 'invalid_peer_id'
    }
  );
});

test('a stats poll names the voice session and carries counts only; its verdict goes back to the peer', () => {
  const target = { roomId: 'abcdefghij', peerId: 'peer-0001', sessionToken: 't'.repeat(32) };
  const stream = { peerId: 'peer-0002', packets: 150, lost: 3, concealedSamples: 960, gaps: 1 };
  const poll = (extra: Record<string, unknown> = {}) =>
    validateClientCommand({
      type: 'room.voice.report',
      payload: {
        ...target,
        rttMs: 42.5,
        jitterBufferMs: null,
        uplink: { packets: 150, lost: 0 },
        transport: 'udp',
        heard: [stream],
        ...extra
      }
    });
  assert.equal(poll().ok, true);
  for (const receiveEngine of ['browser', 'native'] as const) {
    const received = poll({ receiveEngine });
    assert.ok(received.ok && received.envelope.type === 'room.voice.report');
    assert.equal(received.envelope.payload.receiveEngine, receiveEngine);
  }
  assert.equal(poll({ receiveEngine: 'unknown' }).ok, false);
  const nativeHeard = { concealedSamples: 960, gaps: 1 };
  const native = poll({ receiveEngine: 'native', heard: [], nativeHeard });
  assert.ok(native.ok && native.envelope.type === 'room.voice.report');
  assert.deepEqual(native.envelope.payload.nativeHeard, nativeHeard);
  assert.equal(poll({ receiveEngine: 'native', nativeHeard: { ...nativeHeard, gaps: -1 } }).ok, false);
  assert.equal(poll({ rttMs: null, transport: null, heard: [] }).ok, true, 'alone in the room, before ICE settles');
  assert.equal(poll({ rttMs: null, rttUnchanged: true }).ok, true, 'new clients can skip an unchanged sample');
  assert.equal(poll({ rttMs: null, rttUnchanged: false }).ok, false);
  assert.equal(poll({ rttMs: -1, rttUnchanged: true }).ok, false, 'the hint never bypasses RTT validation');
  assert.equal(poll({ heard: [{ ...stream, lost: -1 }] }).ok, false);
  assert.equal(poll({ heard: [{ ...stream, gaps: 0.5 }] }).ok, false);
  assert.equal(poll({ heard: Array.from({ length: 65 }, () => stream) }).ok, false);
  assert.equal(poll({ transport: 'quic' }).ok, false);
  const mic = { expectedMs: 3000, deliveredMs: 0, contextMs: 2990, reopens: 1, replacements: 0 };
  assert.equal(poll({ mic }).ok, true);
  assert.equal(poll({ mic: { ...mic, deliveredMs: -1 } }).ok, false);
  assert.equal(poll({ mic: { ...mic, reopens: 0.5 } }).ok, false);
  assert.equal(poll({ mic: { expectedMs: 3000 } }).ok, false);
  const playout = { totalSeconds: 3, synthesizedSeconds: 0.05, events: 1 };
  const relief = { id: 'e2f04f3a-1fcc-4b2b-889c-09e4a9fa6970', kind: 'screen', outcome: 'failed' };
  const modern = poll({ windowState: 'covered', playout, relief: [relief] });
  assert.ok(modern.ok && modern.envelope.type === 'room.voice.report');
  assert.equal(modern.envelope.payload.windowState, 'covered');
  assert.deepEqual(modern.envelope.payload.playout, playout);
  assert.deepEqual(modern.envelope.payload.relief, [relief]);
  assert.equal(poll({ windowState: 'unknown' }).ok, false);
  assert.equal(poll({ playout: { ...playout, events: -1 } }).ok, false);
  assert.equal(poll({ relief: [{ ...relief, outcome: 'unknown' }] }).ok, false);
  assert.deepEqual(poll({ peerId: 'x' }), { ok: false, code: 'invalid_peer_id' });

  const verdict = (payload: Record<string, unknown>) =>
    parseServerFrame({ type: 'room.voice.quality', payload: { roomId: 'abcdefghij', peerId: 'peer-0001', ...payload } })
      .ok;
  assert.equal(verdict({ level: 'unstable', cause: 'delay' }), true);
  assert.equal(verdict({ level: null, cause: null }), true);
  assert.equal(verdict({ level: 'bad', cause: 'cpu' }), false);
});

test('parseClientEnvelope accepts valid envelopes', () => {
  const result = parseClientEnvelope(JSON.stringify({ type: 'ping', payload: { at: 1 } }));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.envelope.type, 'ping');
  assert.equal(result.envelope.payload.at, 1);
});

test('parseClientEnvelope rejects malformed input', () => {
  assert.equal(parseClientEnvelope('').ok, false);
  assert.equal(parseClientEnvelope('{').ok, false);
  assert.equal(parseClientEnvelope(JSON.stringify({ payload: {} })).ok, false);
});

test('buildRoomRealtimeSummary caps visible peers and sets hiddenPeerCount', () => {
  const peers = Array.from({ length: 8 }, (_, index) => ({
    id: `peer-${index}`,
    name: `User ${index}`,
    muted: false,
    avatarAccent: '#123456',
    avatarColorKey: 'blue',
    avatarUrl: `/api/avatars/av_${index}_deadbeef.webp`
  }));

  const summary = buildRoomRealtimeSummary(
    {
      roomId: 'room1',
      name: 'Lobby',
      isStatic: true,
      relationship: 'owner',
      avatarUrl: '/api/avatars/room_room1_deadbeef.webp'
    },
    peers
  );

  assert.equal(summary.peers, 8);
  assert.equal(summary.visiblePeers.length, MAX_VISIBLE_ROOM_PEERS);
  assert.equal(summary.hiddenPeerCount, 3);
  assert.equal(summary.name, 'Lobby');
  assert.equal(summary.avatarUrl, '/api/avatars/room_room1_deadbeef.webp');
  const firstPeer = defined(summary.visiblePeers[0], 'the first visible peer');
  assert.equal(firstPeer.avatarAccent, '#123456');
  assert.equal(firstPeer.avatarUrl, '/api/avatars/av_0_deadbeef.webp');
  assert.equal('emoji' in summary, false);
});

test('realtime avatar fields remain nullable for legacy summaries', () => {
  const peer = toRoomPeerSummary({ id: 'peer-1', name: 'Guest', muted: false });
  const summary = buildRoomRealtimeSummary({ roomId: 'room1', relationship: 'member' }, [peer]);

  assert.equal(peer.avatarAccent, null);
  assert.equal(peer.avatarUrl, null);
  assert.equal(summary.avatarUrl, null);
  const firstPeer = defined(summary.visiblePeers[0], 'the first visible peer');
  assert.equal(firstPeer.avatarAccent, null);
  assert.equal(firstPeer.avatarUrl, null);
});

test('validateClientCommand enforces ping payload', () => {
  assert.equal(validateClientCommand({ type: 'ping', payload: { at: Date.now() } }).ok, true);
  assert.equal(validateClientCommand({ type: 'ping', payload: {} }).ok, false);
  assert.equal(validateClientCommand({ type: 'unknown', payload: {} }).ok, false);
});

test('buildServerEnvelope preserves optional id', () => {
  const frame = buildServerEnvelope('ready', { userId: 'u1' }, 'req-1');
  assert.equal(frame.type, 'ready');
  assert.equal(frame.id, 'req-1');
  assert.equal(frame.payload.userId, 'u1');
});

test('a command comes back typed with only the fields its schema names', () => {
  const target = { roomId: 'abcdefghij', peerId: 'peer-0001', sessionToken: 't'.repeat(32) };
  const result = validateClientCommand({
    id: 'req-1',
    type: 'room.join',
    payload: { ...target, name: 'Аня', admin: true }
  });
  assert.deepEqual(result, {
    ok: true,
    envelope: { id: 'req-1', type: 'room.join', payload: { ...target, name: 'Аня' } }
  });
  if (!result.ok || result.envelope.type !== 'room.join') return;
  const name: string = result.envelope.payload.name;
  assert.equal(name, 'Аня');

  const update = validateClientCommand({
    type: 'room.peer.update',
    payload: { ...target, patch: { muted: true, viewedScreenPeerId: null, owner: true } }
  });
  assert.deepEqual(update, {
    ok: true,
    envelope: { type: 'room.peer.update', payload: { ...target, patch: { muted: true, viewedScreenPeerId: null } } }
  });
});

test('a malformed command is refused with the code of its first wrong field', () => {
  const target = { roomId: 'abcdefghij', peerId: 'peer-0001', sessionToken: 't'.repeat(32) };
  const refused = (type: string, payload: unknown) => validateClientCommand({ type, payload });

  assert.deepEqual(refused('ping', { at: '1' }), { ok: false, code: 'invalid_ping' });
  assert.deepEqual(refused('room.join', { ...target }), { ok: false, code: 'invalid_name' });
  assert.deepEqual(refused('room.join', { ...target, roomId: 'a b', sessionToken: 'short', name: 'x' }), {
    ok: false,
    code: 'invalid_room_id'
  });
  assert.deepEqual(refused('room.leave', { roomId: 'abcdefghij', peerId: 'peer-0001' }), {
    ok: false,
    code: 'invalid_session_token'
  });
  assert.deepEqual(refused('room.peer.update', { ...target, patch: { muted: 'yes' } }), {
    ok: false,
    code: 'invalid_payload'
  });
  assert.deepEqual(refused('room.peer.update', { ...target }), { ok: false, code: 'invalid_payload' });
  assert.deepEqual(validateClientCommand({ payload: {} }), { ok: false, code: 'invalid_envelope' });
  assert.deepEqual(refused('room.chat.send', {}), { ok: false, code: 'unknown_type' });
});

test('a frame from the server comes back typed only when it matches its event', () => {
  const peer = {
    accountUserId: '',
    avatarAccent: null,
    avatarColorKey: 'blue',
    avatarUrl: null,
    id: 'peer-0001',
    serverMuted: false
  };
  const joined = parseServerFrame({ type: 'room.peer.joined', payload: { roomId: 'abcdefghij', peer } });
  assert.equal(joined.ok, true);
  if (joined.ok && joined.frame.type === 'room.peer.joined') {
    const peerId: string = joined.frame.payload.peer.id;
    assert.equal(peerId, 'peer-0001');
  }

  // A refusal names the claimed type and the first field that did not match, for the log.
  assert.deepEqual(parseServerFrame({ type: 'room.peer.joined', payload: { roomId: 'abcdefghij' } }), {
    ok: false,
    type: 'room.peer.joined',
    reason: '/payload: must have required properties peer'
  });
  assert.deepEqual(
    parseServerFrame({ type: 'room.peer.left', payload: { roomId: 'r', peerId: 'p', reason: 'gone' } }),
    { ok: false, type: 'room.peer.left', reason: '/payload/reason: must be equal to constant' }
  );
  assert.deepEqual(parseServerFrame({ type: 'room.teleported', payload: {} }), {
    ok: false,
    type: 'room.teleported',
    reason: 'unknown event type'
  });
  assert.deepEqual(parseServerFrame('pong'), { ok: false, type: '', reason: 'not a frame' });
  assert.equal(parseServerFrame({ type: 'pong' }).ok, false);
});

test('an error frame passes with any code, so a refusal newer than the client still reaches it', () => {
  const frame = buildServerErrorEnvelope('superseded_join', 'Join replaced by a newer connection', 'req-2');
  assert.deepEqual(parseServerFrame(JSON.parse(JSON.stringify(frame))), { ok: true, frame });
  const newer = { type: 'error', error: { code: 'something_new', message: 'Unknown' } };
  assert.deepEqual(parseServerFrame(newer), { ok: true, frame: newer });
  assert.equal(parseServerFrame({ type: 'error', error: { code: 3 } }).ok, false);
});
