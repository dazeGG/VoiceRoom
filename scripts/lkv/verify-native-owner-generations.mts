// Isolated SFU feasibility fixture. The sender publishes generated PCM through
// NativeAudioSource and never opens a microphone. Both external binaries are
// explicit so the test cannot connect to a configured or deployed room.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { nativeVoiceOwnerIdentity } from '@voiceroom/shared/validation';
import { AccessToken, RoomServiceClient, TrackSource } from 'livekit-server-sdk';
import {
  isNativeVoiceParticipantAbsent,
  removeNativeVoiceParticipant
} from '../../apps/api/src/domains/admission/livekit-admin.ts';

const port = 19740;
const host = '127.0.0.1';
const httpUrl = `http://${host}:${port}`;
const wsUrl = `ws://${host}:${port}`;

function child(t: TestContext, executable: string, args: string[]) {
  const proc = spawn(executable, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const closed = once(proc, 'close').then(() => undefined);
  closed.catch(() => {});
  t.after(async () => {
    proc.kill();
    await closed;
  });
  return proc;
}

async function joinWithoutPublication(t: TestContext, sender: string, room: string, identity: string) {
  const token = new AccessToken('devkey', 'secret', { identity, ttl: '2m' });
  token.addGrant({
    room,
    roomJoin: true,
    canSubscribe: true,
    canPublish: false,
    canPublishSources: [],
    canPublishData: false
  });
  const proc = child(t, sender, [wsUrl, '0', '--wait-publish']);
  const lines = createInterface({ input: proc.stdout });
  const ready: Promise<unknown[]> = once(lines, 'line', { signal: AbortSignal.timeout(15_000) });
  proc.stdin.write((await token.toJwt()) + '\n');
  assert.deepEqual(await ready, ['ready']);
  return async () => {
    const published: Promise<unknown[]> = once(lines, 'line', { signal: AbortSignal.timeout(15_000) });
    proc.stdin.write('publish\n');
    const [sid] = await published;
    assert.ok(typeof sid === 'string');
    assert.match(sid, /^TR_/);
    return sid;
  };
}

async function setMicrophoneGrant(client: RoomServiceClient, room: string, identity: string, enabled: boolean) {
  const updated = await client.updateParticipant(room, identity, {
    permission: {
      canSubscribe: true,
      canPublish: enabled,
      canPublishSources: enabled ? [TrackSource.MICROPHONE] : [],
      canPublishData: false
    }
  });
  assert.equal(updated.permission?.canPublish, enabled);
  assert.deepEqual(updated.permission.canPublishSources, enabled ? [TrackSource.MICROPHONE] : []);
}

async function observePublication(client: RoomServiceClient, room: string, identity: string, trackSid: string) {
  const until = performance.now() + 5000;
  for (;;) {
    const member = await client.getParticipant(room, identity);
    if (member.tracks.some((track) => track.sid === trackSid && track.source === TrackSource.MICROPHONE)) return member;
    assert.ok(performance.now() < until, 'SFU did not observe the synthetic publication');
    await delay(50);
  }
}

test('confirmed retirement of a generation leaves its independently addressed successor publishing', async (t) => {
  const binary = process.env.VR_VOICE_TEST_LIVEKIT;
  const sender = process.env.VR_VOICE_TEST_SENDER;
  assert.ok(binary && sender, 'set VR_VOICE_TEST_LIVEKIT and VR_VOICE_TEST_SENDER to the pinned fixture binaries');
  const version = execFileSync(binary, ['--version'], { encoding: 'utf8', windowsHide: true });
  assert.equal(version.trim(), 'livekit-server version 1.13.11-vr.1');
  const config = [`port: ${port}`, 'rtc:', `  tcp_port: ${port + 1}`, `  udp_port: ${port + 2}`].join('\n');
  // An unrelated listener must never be treated as our private server.
  const existing = await fetch(httpUrl, { signal: AbortSignal.timeout(500) }).then(
    () => true,
    () => false
  );
  assert.equal(existing, false, 'fixture port already in use');
  const server = child(t, binary, ['--dev', '--config-body', config, '--bind', host, '--node-ip', host]);
  server.stdout.resume();
  const until = performance.now() + 10_000;
  while (true) {
    assert.equal(server.exitCode, null, 'private SFU exited');
    if (
      await fetch(httpUrl, { signal: AbortSignal.timeout(500) }).then(
        (response) => response.ok,
        () => false
      )
    )
      break;
    assert.ok(performance.now() < until, 'private SFU timed out');
    await delay(50);
  }
  const room = 'owner-fixture-' + randomUUID();
  const client = new RoomServiceClient(httpUrl, 'devkey', 'secret', { requestTimeout: 3, failover: false });
  const peer = 'fixture-peer';
  const old = nativeVoiceOwnerIdentity(peer, randomUUID());
  const successor = nativeVoiceOwnerIdentity(peer, randomUUID());
  const publishFirst = await joinWithoutPublication(t, sender, room, old);
  const publishSuccessor = await joinWithoutPublication(t, sender, room, successor);
  const initial = await client.listParticipants(room);
  assert.equal(initial.length, 2);
  assert.ok(initial.every((member) => member.permission?.canPublish === false && !member.tracks.length));
  await setMicrophoneGrant(client, room, old, true);
  const firstTrack = await publishFirst();
  const before = await observePublication(client, room, old, firstTrack);

  // Capture an issued cleanup's immutable target before the first removal.
  // This dispatcher delays its delivery until the next generation is present.
  let releaseDelivery!: () => void;
  const delivery = new Promise<void>((resolve) => {
    releaseDelivery = resolve;
  });
  const outstanding = removeNativeVoiceParticipant(
    {
      removeParticipant: async (targetRoom, identity) => {
        await delivery;
        return client.removeParticipant(targetRoom, identity);
      },
      getParticipant: (targetRoom, identity) => client.getParticipant(targetRoom, identity)
    },
    room,
    old
  );
  await setMicrophoneGrant(client, room, old, false);
  assert.equal((await client.getParticipant(room, successor)).permission?.canPublish, false);
  await removeNativeVoiceParticipant(client, room, old);
  await assert.rejects(client.getParticipant(room, old), (error) => {
    assert.ok(isNativeVoiceParticipantAbsent(error));
    if (error instanceof Error) t.diagnostic('confirmed lost generation: ' + error.message);
    return true;
  });
  await setMicrophoneGrant(client, room, successor, true);
  const newTrack = await publishSuccessor();
  const joined = await observePublication(client, room, successor, newTrack);
  assert.notEqual(joined.sid, before.sid);

  releaseDelivery();
  await outstanding;
  const survivors = await client.listParticipants(room);
  assert.deepEqual(
    survivors.map(({ sid }) => sid),
    [joined.sid]
  );
  assert.ok(survivors[0]?.tracks.some((track) => track.sid === newTrack && track.source === TrackSource.MICROPHONE));
  await removeNativeVoiceParticipant(client, room, successor);
});
