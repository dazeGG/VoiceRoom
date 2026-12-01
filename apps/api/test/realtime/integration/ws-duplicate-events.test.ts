// Regression: a single room.peer.update must fan out exactly one
// room.peer.updated to each other active peer (it once came three times).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { openWs, sendWs, joinVoiceRoom, waitForWsType } from '../../ws-harness.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { RoomCreated, RoomPeers } from '@voiceroom/shared/contracts/rooms';
import {
  registerAccount,
  request,
  socketDir,
  startServer,
  waitForHealthz,
  type ServerLogs
} from '../../fakes/server-process.ts';

const PEER_A = 'peer-dup-a1';
const PEER_B = 'peer-dup-b1';
const TOKEN_A = 'a'.repeat(32);
const TOKEN_B = 'b'.repeat(32);
const WEBP = 'UklGRjIAAABXRUJQVlA4ICYAAACQAQCdASoBAAEAAUAmJZgCdLoAA5gA/vSIh27F28hv/Abr4tl8AA==';
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNQCk0DAAF6AN4UUa7KAAAAAElFTkSuQmCC';
const INITIAL_AVATAR = `data:image/webp;base64,${WEBP}`;
const UPDATED_AVATAR = `data:image/png;base64,${PNG}`;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function getImage(socketPath: string, path: string) {
  return new Promise<{ status: number | undefined; headers: http.IncomingHttpHeaders; bytes: Buffer }>(
    (resolve, reject) => {
      http
        .get({ socketPath, path }, (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () =>
            resolve({ status: response.statusCode, headers: response.headers, bytes: Buffer.concat(chunks) })
          );
          response.on('error', reject);
        })
        .on('error', reject);
    }
  );
}

test('guest avatar URLs serve versioned images, with one peer update per change', async (t) => {
  const { dir, socketPath } = socketDir('voice-room-dup-');
  const { cleanup, databaseUrl } = await createTestDatabase(t);
  const logs: ServerLogs = { stdout: '', stderr: '' };
  const child = startServer(socketPath, databaseUrl, logs, { AUTH_RATE_LIMIT: '0' });
  t.after(() => {
    child.kill('SIGTERM');
    fs.rmSync(dir, { recursive: true, force: true });
    return cleanup();
  });

  try {
    await waitForHealthz(socketPath);

    const cookie = await registerAccount(socketPath, 'avatarobserver');
    const created = await request(
      socketPath,
      { method: 'POST', pathname: '/api/rooms', body: { isStatic: true, name: 'Guest avatars' }, cookie },
      RoomCreated
    );
    assert.equal(created.status, 201);
    const { roomId } = created.body;
    const aliceTarget = { roomId, peerId: PEER_A, sessionToken: TOKEN_A };
    const avatarPath = (peerId: string) => `/api/rooms/${roomId}/peers/${peerId}/avatar`;

    const bob = openWs(socketPath, { cookie });
    t.after(() => bob.ws.close());
    await bob.ready;
    const bobSnapshot = await joinVoiceRoom(bob, {
      roomId,
      peerId: PEER_B,
      sessionToken: TOKEN_B,
      name: 'Bob',
      guestAvatar: INITIAL_AVATAR
    });
    assert.ok(bobSnapshot.payload.peers.find((peer) => peer.id === PEER_B)?.accountUserId);

    const alice = openWs(socketPath);
    t.after(() => alice.ws.close());
    await alice.ready;
    const snapshot = await joinVoiceRoom(alice, {
      ...aliceTarget,
      name: 'Alice',
      guestAvatar: INITIAL_AVATAR,
      guestAvatarAccent: '#aa4477'
    });

    const joined = await waitForWsType(bob.frames, 'room.peer.joined', (frame) => frame.payload.peer.id === PEER_A);
    const initialUrl = joined.payload.peer.avatarUrl;
    assert.ok(initialUrl);
    assert.match(initialUrl, new RegExp(`^${avatarPath(PEER_A)}\\?v=[a-f0-9]{24}$`));
    assert.equal(joined.payload.peer.avatarAccent, '#aa4477');
    assert.equal(snapshot.payload.peers.find((peer) => peer.id === PEER_A)?.avatarUrl, initialUrl);

    const summary = await waitForWsType(bob.frames, 'room.summary', (frame) =>
      frame.payload.room.visiblePeers.some((peer) => peer.id === PEER_A)
    );
    assert.equal(summary.payload.room.visiblePeers.find((peer) => peer.id === PEER_A)?.avatarUrl, initialUrl);
    const peers = await request(socketPath, { pathname: `/api/rooms/${roomId}/peers`, cookie }, RoomPeers);
    assert.equal(peers.body.peers.find((peer) => peer.id === PEER_A)?.avatarUrl, initialUrl);

    const initialImage = await getImage(socketPath, initialUrl);
    assert.equal(initialImage.status, 200);
    assert.equal(initialImage.headers['content-type'], 'image/webp');
    assert.equal(initialImage.headers['cache-control'], 'private, max-age=31536000, immutable');
    assert.equal(initialImage.headers['x-content-type-options'], 'nosniff');
    assert.deepEqual(initialImage.bytes, Buffer.from(WEBP, 'base64'));
    assert.equal((await getImage(socketPath, avatarPath(PEER_B))).status, 404);
    assert.equal((await getImage(socketPath, avatarPath('unknown-peer'))).status, 404);

    const bobSince = bob.frames.length;

    sendWs(alice.ws, 'room.peer.update', {
      ...aliceTarget,
      patch: { guestAvatar: INITIAL_AVATAR, guestAvatarAccent: '#aa4477' }
    });
    sendWs(alice.ws, 'room.peer.update', {
      ...aliceTarget,
      patch: { guestAvatar: 'data:image/png;base64,AAAA' }
    });
    sendWs(alice.ws, 'room.peer.update', {
      ...aliceTarget,
      patch: { muted: true, guestAvatar: UPDATED_AVATAR, guestAvatarAccent: '#225566' }
    });

    // Wait for the first updated event, then let any duplicates settle.
    const update = await waitForWsType(bob.frames, 'room.peer.updated', (frame) => frame.payload.peer.id === PEER_A);
    const updatedUrl = update.payload.peer.avatarUrl;
    assert.ok(updatedUrl);
    assert.notEqual(updatedUrl, initialUrl);
    assert.equal(update.payload.peer.muted, true);
    assert.equal(update.payload.peer.avatarAccent, '#225566');
    await delay(200);

    const updatesForAlice = bob.frames
      .slice(bobSince)
      .filter((frame) => frame.type === 'room.peer.updated' && frame.payload.peer.id === PEER_A).length;

    assert.equal(
      updatesForAlice,
      1,
      `Bob received ${updatesForAlice} room.peer.updated events for a single change (expected 1)`
    );

    const updatedImage = await getImage(socketPath, updatedUrl);
    assert.equal(updatedImage.status, 200);
    assert.equal(updatedImage.headers['content-type'], 'image/png');
    assert.deepEqual(updatedImage.bytes, Buffer.from(PNG, 'base64'));
    assert.equal((await getImage(socketPath, initialUrl)).status, 404);

    sendWs(alice.ws, 'room.peer.update', {
      ...aliceTarget,
      patch: { guestAvatar: null }
    });
    const removed = await waitForWsType(
      bob.frames,
      'room.peer.updated',
      (frame) => frame.payload.peer.id === PEER_A && frame.payload.peer.avatarUrl === null
    );
    assert.equal(removed.payload.peer.avatarAccent, null);
    assert.equal((await getImage(socketPath, updatedUrl)).status, 404);

    sendWs(alice.ws, 'room.peer.update', { ...aliceTarget, patch: { guestAvatar: UPDATED_AVATAR } });
    await waitForWsType(
      bob.frames,
      'room.peer.updated',
      (frame) => frame.payload.peer.id === PEER_A && frame.payload.peer.avatarUrl === updatedUrl,
      5000,
      bob.frames.indexOf(removed) + 1
    );
    sendWs(alice.ws, 'room.leave', aliceTarget);
    await waitForWsType(bob.frames, 'room.peer.left', (frame) => frame.payload.peerId === PEER_A);
    assert.equal((await getImage(socketPath, updatedUrl)).status, 404);
  } catch (error) {
    if (logs.stderr.trim()) {
      console.error('Server stderr:\n', logs.stderr.trimEnd());
    }
    throw error;
  }
});
