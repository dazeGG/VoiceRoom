import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { SignedIn } from '@voiceroom/shared/contracts/account';
import { Failure } from '@voiceroom/shared/contracts/http';
import { RoomChat, RoomMessageAnswer } from '@voiceroom/shared/contracts/messages';
import { RoomCreated, RoomStatus } from '@voiceroom/shared/contracts/rooms';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { TSchema } from 'typebox';
import { sql } from 'kysely';
import { createTestDatabase } from '../../db-harness.ts';
import { readHistory } from '../../../src/domains/admin/metrics-history.repository.ts';
import { personKey } from '../../../src/domains/admin/metrics-activity.policy.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { lockKeys, lockXact } from '../../../src/platform/db/locks.ts';
import {
  cookieFrom,
  request,
  socketDir,
  startServer,
  waitForHealthz,
  type ServerLogs
} from '../../fakes/server-process.ts';
import { openWs, joinVoiceRoom, subscribeRoomPreview, waitForWsType } from '../../ws-harness.ts';

type CookieOption = { cookie?: string };

/** POST with the session cookie of `cookie`; the answer carries the first Set-Cookie as `name=value`. */
async function postJson<const Schema extends TSchema>(
  socketPath: string,
  pathname: string,
  schema: Schema,
  body: unknown,
  { cookie }: CookieOption = {}
) {
  const response = await request(socketPath, { method: 'POST', pathname, body, cookie }, schema);
  return { ...response, setCookie: cookieFrom(response.setCookie) };
}

function patchJson<const Schema extends TSchema>(
  socketPath: string,
  pathname: string,
  schema: Schema,
  body: unknown,
  { cookie }: CookieOption = {}
) {
  return request(socketPath, { method: 'PATCH', pathname, body, cookie }, schema);
}

function getJson<const Schema extends TSchema>(socketPath: string, pathname: string, schema: Schema) {
  return request(socketPath, { pathname }, schema);
}

const PEER_ID = 'peer-chat1';
const TOKEN = 'c'.repeat(32);

test('chat API persists, streams, and respects room auth', async (t) => {
  const { dir, socketPath } = socketDir();
  const { cleanup, databaseUrl } = await createTestDatabase(t);
  const logs: ServerLogs = { stdout: '', stderr: '' };
  const child = startServer(socketPath, databaseUrl, logs);
  t.after(() => {
    child.kill('SIGTERM');
    fs.rmSync(dir, { recursive: true, force: true });
    return cleanup();
  });

  try {
    await waitForHealthz(socketPath);

    const created = await postJson(socketPath, '/api/rooms', RoomCreated, {});
    assert.equal(created.status, 201);

    const voice = openWs(socketPath);
    await voice.ready;
    await joinVoiceRoom(voice, {
      roomId: created.body.roomId,
      peerId: PEER_ID,
      sessionToken: TOKEN,
      name: 'Alice'
    });

    const empty = await getJson(socketPath, `/api/rooms/${created.body.roomId}/chat`, RoomChat);
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body.messages, []);

    const posted = await postJson(socketPath, `/api/rooms/${created.body.roomId}/chat`, RoomMessageAnswer, {
      name: 'Alice',
      peerId: PEER_ID,
      sessionToken: TOKEN,
      text: 'Привет, чат!'
    });
    assert.equal(posted.status, 201);
    assert.equal(posted.body.message.text, 'Привет, чат!');

    const streamed = await waitForWsType(
      voice.frames,
      'room.chat.message',
      (frame) => frame.payload.message.text === 'Привет, чат!'
    );
    assert.equal(streamed.payload.message.text, 'Привет, чат!');

    const rejectedEdit = await patchJson(
      socketPath,
      `/api/rooms/${created.body.roomId}/chat/${posted.body.message.id}`,
      Failure,
      { peerId: PEER_ID, sessionToken: 'x'.repeat(32), text: 'spoofed edit' }
    );
    assert.equal(rejectedEdit.status, 403);

    const editedText = '  Изменено\n\n\n```html\n  <article>x</article>\n```\n';
    const edited = await patchJson(
      socketPath,
      `/api/rooms/${created.body.roomId}/chat/${posted.body.message.id}`,
      RoomMessageAnswer,
      {
        peerId: PEER_ID,
        sessionToken: TOKEN,
        text: editedText
      }
    );
    assert.equal(edited.status, 200);
    assert.equal(edited.body.message.text, editedText);
    assert.deepEqual(edited.body.message.content, { version: 1, segments: [{ type: 'text', text: editedText }] });
    assert.equal(typeof edited.body.message.editedAt, 'number');

    const streamedEdit = await waitForWsType(
      voice.frames,
      'room.chat.edited',
      (frame) => frame.payload.message.id === posted.body.message.id
    );
    assert.equal(streamedEdit.payload.message.text, editedText);
    assert.equal(streamedEdit.payload.message.editedAt, edited.body.message.editedAt);

    const after = await getJson(socketPath, `/api/rooms/${created.body.roomId}/chat`, RoomChat);
    assert.equal(after.status, 200);
    assert.equal(after.body.messages.length, 1);
    assert.equal(after.body.messages[0]?.text, editedText);
    assert.equal(after.body.messages[0]?.editedAt, edited.body.message.editedAt);

    // Blank lines and indentation are part of Markdown source.
    const markdown = 'line1\n\n\n  line2\nline3';
    const multi = await postJson(socketPath, `/api/rooms/${created.body.roomId}/chat`, RoomMessageAnswer, {
      name: 'Alice',
      peerId: PEER_ID,
      sessionToken: TOKEN,
      text: markdown
    });
    assert.equal(multi.status, 201);
    assert.equal(multi.body.message.text, markdown);

    voice.ws.close();
  } catch (error) {
    if (logs.stderr.trim()) {
      console.error('Server stderr:\n', logs.stderr.trimEnd());
    }
    throw error;
  }
});

test('chat API rejects anonymous room-link posting without active presence', async (t) => {
  const { dir, socketPath } = socketDir();
  const { cleanup, databaseUrl } = await createTestDatabase(t);
  const logs: ServerLogs = { stdout: '', stderr: '' };
  const child = startServer(socketPath, databaseUrl, logs);
  t.after(() => {
    child.kill('SIGTERM');
    fs.rmSync(dir, { recursive: true, force: true });
    return cleanup();
  });

  try {
    await waitForHealthz(socketPath);

    const created = await postJson(socketPath, '/api/rooms', RoomCreated, { isStatic: false });
    assert.equal(created.status, 201);

    const preview = openWs(socketPath);
    await preview.ready;
    await subscribeRoomPreview(preview, created.body.roomId);

    const posted = await postJson(socketPath, `/api/rooms/${created.body.roomId}/chat`, Failure, {
      name: 'Link Guest',
      text: 'Пишу без входа в голос'
    });
    assert.equal(posted.status, 403);
    assert.equal(posted.body.error, 'Active room presence or login required');

    const after = await getJson(socketPath, `/api/rooms/${created.body.roomId}/chat`, RoomChat);
    assert.equal(after.status, 200);
    assert.equal(after.body.messages.length, 0);

    preview.ws.close();
  } catch (error) {
    if (logs.stderr.trim()) {
      console.error('Server stderr:\n', logs.stderr.trimEnd());
    }
    throw error;
  }
});

test('account chat uses the current profile and refreshes active room peers after rename', async (t) => {
  const { dir, socketPath } = socketDir();
  const { cleanup, databaseUrl } = await createTestDatabase(t);
  const logs: ServerLogs = { stdout: '', stderr: '' };
  const child = startServer(socketPath, databaseUrl, logs);
  t.after(() => {
    child.kill('SIGTERM');
    fs.rmSync(dir, { recursive: true, force: true });
    return cleanup();
  });

  try {
    await waitForHealthz(socketPath);

    const registered = await postJson(socketPath, '/api/auth/register', SignedIn, {
      login: 'preview-chat-user',
      displayName: 'Preview User',
      password: 'password123',
      passwordConfirm: 'password123'
    });
    assert.equal(registered.status, 201);
    const sessionCookie = registered.setCookie;
    const accountPeerId = `auth-${registered.body.user.id}`;

    const created = await postJson(socketPath, '/api/rooms', RoomCreated, { isStatic: false });
    assert.equal(created.status, 201);

    const voice = openWs(socketPath, { cookie: sessionCookie });
    await voice.ready;
    const joined = await joinVoiceRoom(voice, {
      roomId: created.body.roomId,
      peerId: 'preview-voice-user',
      sessionToken: TOKEN,
      name: 'Ignored client name'
    });
    assert.equal(joined.payload.peers.find((peer) => peer.id === 'preview-voice-user')?.name, 'Preview User');

    const first = await postJson(
      socketPath,
      `/api/rooms/${created.body.roomId}/chat`,
      RoomMessageAnswer,
      {
        name: 'Spoofed Name',
        text: 'Первое сообщение из превью'
      },
      { cookie: sessionCookie }
    );
    assert.equal(first.status, 201);
    assert.equal(first.body.message.peerId, accountPeerId);
    assert.equal(first.body.message.name, 'Preview User');
    assert.equal(first.body.message.avatarColorKey, registered.body.user.avatarColorKey);

    const second = await postJson(
      socketPath,
      `/api/rooms/${created.body.roomId}/chat`,
      RoomMessageAnswer,
      {
        name: 'Another Spoof',
        text: 'Второе сообщение из превью'
      },
      { cookie: sessionCookie }
    );
    assert.equal(second.status, 201);
    assert.equal(second.body.message.peerId, accountPeerId);
    assert.equal(second.body.message.name, 'Preview User');
    assert.equal(second.body.message.avatarColorKey, first.body.message.avatarColorKey);

    // An account-backed active peer remains authoritative even if its HTTP
    // session cookie is absent; the request body cannot spoof the live name.
    const beforeActivePeerPost = voice.frames.length;
    const activePeerPost = await postJson(socketPath, `/api/rooms/${created.body.roomId}/chat`, RoomMessageAnswer, {
      name: 'Spoofed Active Name',
      peerId: 'preview-voice-user',
      sessionToken: TOKEN,
      text: 'Сообщение из активной комнаты без cookie'
    });
    assert.equal(activePeerPost.status, 201);
    assert.equal(activePeerPost.body.message.name, 'Preview User');
    assert.equal(activePeerPost.body.message.authorUserId, registered.body.user.id);
    const activePeerBroadcast = await waitForWsType(
      voice.frames,
      'room.chat.message',
      (frame) => frame.payload.message.id === activePeerPost.body.message.id,
      5000,
      beforeActivePeerPost
    );
    assert.equal(activePeerBroadcast.payload.message.name, 'Preview User');

    const beforeRename = voice.frames.length;
    const renamed = await postJson(
      socketPath,
      '/api/auth/profile',
      SignedIn,
      { displayName: 'Current Profile' },
      { cookie: sessionCookie }
    );
    assert.equal(renamed.status, 200);

    const peerUpdated = await waitForWsType(
      voice.frames,
      'room.peer.updated',
      (frame) => frame.payload.peer.id === 'preview-voice-user',
      5000,
      beforeRename
    );
    assert.equal(peerUpdated.payload.peer.name, 'Current Profile');

    const history = await getJson(socketPath, `/api/rooms/${created.body.roomId}/chat`, RoomChat);
    assert.equal(history.status, 200);
    assert.deepEqual(
      history.body.messages.map((message) => message.name),
      ['Current Profile', 'Current Profile', 'Current Profile']
    );

    voice.ws.close();
  } catch (error) {
    if (logs.stderr.trim()) {
      console.error('Server stderr:\n', logs.stderr.trimEnd());
    }
    throw error;
  }
});

test('chat API returns not found when posting to a missing room', async (t) => {
  const { dir, socketPath } = socketDir();
  const { cleanup, databaseUrl } = await createTestDatabase(t);
  const logs: ServerLogs = { stdout: '', stderr: '' };
  const child = startServer(socketPath, databaseUrl, logs);
  t.after(() => {
    child.kill('SIGTERM');
    fs.rmSync(dir, { recursive: true, force: true });
    return cleanup();
  });

  try {
    await waitForHealthz(socketPath);

    const posted = await postJson(socketPath, '/api/rooms/missing-room1/chat', Failure, {
      name: 'Link Guest',
      text: 'hello?'
    });
    assert.equal(posted.status, 404);
    assert.equal(posted.body.error, 'Room not found');
  } catch (error) {
    if (logs.stderr.trim()) {
      console.error('Server stderr:\n', logs.stderr.trimEnd());
    }
    throw error;
  }
});

test('chat API still protects active voice peer identities', async (t) => {
  const { dir, socketPath } = socketDir();
  const { cleanup, databaseUrl, pool } = await createTestDatabase(t);
  const logs: ServerLogs = { stdout: '', stderr: '' };
  const child = startServer(socketPath, databaseUrl, logs);
  t.after(() => {
    child.kill('SIGTERM');
    fs.rmSync(dir, { recursive: true, force: true });
    return cleanup();
  });

  try {
    await waitForHealthz(socketPath);

    const created = await postJson(socketPath, '/api/rooms', RoomCreated, {});
    assert.equal(created.status, 201);

    const voice = openWs(socketPath);
    await voice.ready;
    const guestId = randomUUID();
    await joinVoiceRoom(voice, {
      roomId: created.body.roomId,
      peerId: PEER_ID,
      sessionToken: TOKEN,
      name: 'Alice',
      guestId
    });

    const spoofed = await postJson(socketPath, `/api/rooms/${created.body.roomId}/chat`, Failure, {
      name: 'Mallory',
      peerId: PEER_ID,
      text: 'spoof'
    });
    assert.equal(spoofed.status, 403);
    assert.equal(spoofed.body.error, 'Invalid peer session');

    const valid = await postJson(socketPath, `/api/rooms/${created.body.roomId}/chat`, RoomMessageAnswer, {
      name: 'Alice',
      peerId: PEER_ID,
      sessionToken: TOKEN,
      text: 'valid'
    });
    assert.equal(valid.status, 201);
    assert.equal(valid.body.message.peerId, PEER_ID);
    const db = kyselyOn(pool);
    const captured = () =>
      db
        .selectFrom('metrics_guest_messages')
        .selectAll()
        .where('message_id', '=', valid.body.message.id)
        .executeTakeFirst();
    let attribution = await captured();
    for (let attempt = 0; !attribution && attempt < 40; attempt++) {
      await setTimeout(10);
      attribution = await captured();
    }
    assert.deepEqual(attribution, {
      message_id: valid.body.message.id,
      guest_id: guestId,
      at: new Date(valid.body.message.createdAt)
    });
    const history = await readHistory(db, new Date());
    assert.ok(
      history.actions.some((event) => event.person === personKey('guest', guestId) && event.action === 'message')
    );
    assert.ok(!JSON.stringify(valid.body).includes(guestId));

    const maintenance = await pool.connect();
    try {
      await maintenance.query('BEGIN');
      await lockXact(kyselyOn(maintenance), lockKeys.metricsHistory);
      const send = (text: string) =>
        postJson(socketPath, `/api/rooms/${created.body.roomId}/chat`, RoomMessageAnswer, {
          peerId: PEER_ID,
          sessionToken: TOKEN,
          text
        });
      const withLockHeld = await send('capture while the history lock is held');
      assert.equal(withLockHeld.status, 201);
      const capturedUnderLock = () =>
        db
          .selectFrom('metrics_guest_messages')
          .select('message_id')
          .where('message_id', '=', withLockHeld.body.message.id)
          .executeTakeFirst();
      for (let attempt = 0; attempt < 40 && !(await capturedUnderLock()); attempt++) await setTimeout(10);
      assert.ok(await capturedUnderLock(), 'capture does not wait on the history lock');

      // Simulate slow analytics writes long enough to make capture concurrency observable.
      await maintenance.query('LOCK TABLE metrics_guest_messages IN SHARE MODE');
      const burst = Promise.all(Array.from({ length: 14 }, (_, index) => send(`burst ${index}`)));
      const result = await Promise.race([burst, setTimeout(1200, null, { ref: false })]);
      assert.ok(
        result?.every((posted) => posted.status === 201),
        'guest sends finish while metrics writes are blocked'
      );
      const { rows } = await sql<{ waiting: number }>`
        SELECT count(*)::int AS waiting FROM pg_locks
        WHERE database = (SELECT oid FROM pg_database WHERE datname = current_database())
          AND (relation = 'metrics_guest_messages'::regclass OR locktype = 'advisory') AND NOT granted
      `.execute(db);
      assert.equal(rows[0]?.waiting, 3, 'only three detached captures hold pool connections');
      const status = await Promise.race([
        getJson(socketPath, `/api/rooms/${created.body.roomId}/chat`, RoomChat),
        setTimeout(750, null, { ref: false })
      ]);
      assert.equal(status?.status, 200, 'an ordinary read can get a pool connection during capture');
    } finally {
      await maintenance.query('ROLLBACK');
      maintenance.release();
    }

    await pool.query(`
      CREATE FUNCTION fail_guest_message_metrics() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'fixture guest analytics failure'; END; $$;
      CREATE TRIGGER fail_guest_message_metrics BEFORE INSERT ON metrics_guest_messages
        FOR EACH ROW EXECUTE FUNCTION fail_guest_message_metrics();
    `);
    const unaffected = await postJson(socketPath, `/api/rooms/${created.body.roomId}/chat`, RoomMessageAnswer, {
      name: 'Alice',
      peerId: PEER_ID,
      sessionToken: TOKEN,
      text: 'still sent'
    });
    assert.equal(unaffected.status, 201);
    assert.equal(unaffected.body.message.text, 'still sent');

    voice.ws.close();
  } catch (error) {
    if (logs.stderr.trim()) {
      console.error('Server stderr:\n', logs.stderr.trimEnd());
    }
    throw error;
  }
});

test('chat API rate limits room-link posts per room and IP', async (t) => {
  const { dir, socketPath } = socketDir();
  const { cleanup, databaseUrl } = await createTestDatabase(t);
  const logs: ServerLogs = { stdout: '', stderr: '' };
  const child = startServer(socketPath, databaseUrl, logs, {
    ROOM_CHAT_RATE_LIMIT: '1',
    ROOM_CHAT_RATE_WINDOW_MS: '60000'
  });
  t.after(() => {
    child.kill('SIGTERM');
    fs.rmSync(dir, { recursive: true, force: true });
    return cleanup();
  });

  try {
    await waitForHealthz(socketPath);

    const registered = await postJson(socketPath, '/api/auth/register', SignedIn, {
      login: 'rate-chat-user',
      password: 'password123',
      passwordConfirm: 'password123'
    });
    assert.equal(registered.status, 201);
    const sessionCookie = registered.setCookie;

    const created = await postJson(socketPath, '/api/rooms', RoomCreated, { isStatic: false });
    assert.equal(created.status, 201);

    const first = await postJson(
      socketPath,
      `/api/rooms/${created.body.roomId}/chat`,
      RoomMessageAnswer,
      {
        name: 'Link Guest',
        text: 'first'
      },
      { cookie: sessionCookie }
    );
    assert.equal(first.status, 201);

    const second = await postJson(
      socketPath,
      `/api/rooms/${created.body.roomId}/chat`,
      Failure,
      {
        name: 'Link Guest',
        text: 'second'
      },
      { cookie: sessionCookie }
    );
    assert.equal(second.status, 429);
    assert.equal(second.body.error, 'Too many chat messages');
    assert.equal(typeof second.body.retryAfterSeconds, 'number');
  } catch (error) {
    if (logs.stderr.trim()) {
      console.error('Server stderr:\n', logs.stderr.trimEnd());
    }
    throw error;
  }
});

test('manual static-room chat scenario survives API restart without voice join', async (t) => {
  const { dir, socketPath } = socketDir();
  const { cleanup, databaseUrl } = await createTestDatabase(t);
  const logs: ServerLogs = { stdout: '', stderr: '' };
  let child = startServer(socketPath, databaseUrl, logs);
  t.after(() => {
    child.kill('SIGTERM');
    fs.rmSync(dir, { recursive: true, force: true });
    return cleanup();
  });

  try {
    await waitForHealthz(socketPath);

    const registered = await postJson(socketPath, '/api/auth/register', SignedIn, {
      login: 'manual-owner',
      password: 'password123'
    });
    assert.equal(registered.status, 201);
    const sessionCookie = registered.setCookie;

    const created = await postJson(
      socketPath,
      '/api/rooms',
      RoomCreated,
      { isStatic: true },
      { cookie: sessionCookie }
    );
    assert.equal(created.status, 201);
    assert.equal(created.body.isStatic, true);

    const statusBeforeRestart = await getJson(socketPath, `/api/rooms/${created.body.roomId}`, RoomStatus);
    assert.equal(statusBeforeRestart.status, 200);
    assert.equal(statusBeforeRestart.body.exists, true);
    assert.equal(statusBeforeRestart.body.isStatic, true);

    const posted = await postJson(
      socketPath,
      `/api/rooms/${created.body.roomId}/chat`,
      RoomMessageAnswer,
      {
        name: 'Manual Guest',
        text: 'Сообщение до перезапуска API'
      },
      { cookie: sessionCookie }
    );
    assert.equal(posted.status, 201);
    assert.equal(posted.body.message.peerId, `auth-${registered.body.user.id}`);

    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));

    const restartLogs: ServerLogs = { stdout: '', stderr: '' };
    child = startServer(socketPath, databaseUrl, restartLogs);
    await waitForHealthz(socketPath);

    const statusAfterRestart = await getJson(socketPath, `/api/rooms/${created.body.roomId}`, RoomStatus);
    assert.equal(statusAfterRestart.status, 200);
    assert.equal(statusAfterRestart.body.exists, true);
    assert.equal(statusAfterRestart.body.isStatic, true);

    const chatAfterRestart = await getJson(socketPath, `/api/rooms/${created.body.roomId}/chat`, RoomChat);
    assert.equal(chatAfterRestart.status, 200);
    assert.equal(chatAfterRestart.body.messages.length, 1);
    assert.equal(chatAfterRestart.body.messages[0]?.id, posted.body.message.id);
    assert.equal(chatAfterRestart.body.messages[0]?.text, 'Сообщение до перезапуска API');
  } catch (error) {
    if (logs.stderr.trim()) {
      console.error('Server stderr:\n', logs.stderr.trimEnd());
    }
    throw error;
  }
});
