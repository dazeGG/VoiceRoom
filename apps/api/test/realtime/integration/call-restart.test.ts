import fs from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { RoomCreated } from '@voiceroom/shared/contracts/rooms';
import { createTestDatabase } from '../../db-harness.ts';
import { request, socketDir, startServer, waitForHealthz, registerAccount } from '../../fakes/server-process.ts';
import { joinVoiceRoom, openWs } from '../../ws-harness.ts';

// On Windows child.kill terminates the process without delivering SIGTERM.
test(
  'a graceful API restart retains both clocks through a real authenticated rejoin',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { dir, socketPath } = socketDir();
    const { databaseUrl, cleanup } = await createTestDatabase(t);
    const logs = { stdout: '', stderr: '' };
    const start = () => startServer(socketPath, databaseUrl, logs, { MEDIA_STORAGE_DIR: dir, AUTH_RATE_LIMIT: '0' });
    let child = start();
    function stop(): Promise<number | null> {
      return new Promise((resolve) => {
        child.once('exit', resolve);
        child.kill('SIGTERM');
      });
    }
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        await stop();
      }
      await cleanup();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    await waitForHealthz(socketPath);
    const cookie = await registerAccount(socketPath, 'restart-owner');
    const created = await request(
      socketPath,
      { method: 'POST', pathname: '/api/rooms', cookie, body: { name: 'Restart', isStatic: false } },
      RoomCreated
    );
    assert.equal(created.status, 201);
    const seat = { roomId: created.body.roomId, peerId: 'restart-peer', sessionToken: 's'.repeat(32), name: 'Owner' };
    async function join() {
      const socket = openWs(socketPath, { cookie });
      await socket.ready;
      const { payload } = await joinVoiceRoom(socket, seat);
      const joined = payload.peers.find((peer) => peer.id === seat.peerId)?.joinedAt;
      assert.ok(joined && payload.voiceActiveSince);
      return { joined, since: payload.voiceActiveSince };
    }
    const before = await join();
    assert.equal(await stop(), 0, logs.stderr);
    child = start();
    await waitForHealthz(socketPath);
    assert.deepEqual(await join(), before);
  }
);
