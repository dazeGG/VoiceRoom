import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import test from 'node:test';
import {
  ParticipantInfo,
  ParticipantPermission,
  RoomServiceClient,
  ServerError,
  TrackSource,
  type UpdateParticipantOptions
} from 'livekit-server-sdk';
import { Me } from '@voiceroom/shared/contracts/account';
import { NativeVoiceMediaAcknowledgement } from '@voiceroom/shared/contracts/admission';
import {
  CallAnswer,
  PrivateCallBootstrap,
  PrivateCallMediaAdmission,
  PrivateCallMediaMapping
} from '@voiceroom/shared/contracts/rings';
import { createApiRuntime } from '../../../src/app/api-runtime.ts';
import { createCredentialBoundaryService } from '../../../src/domains/admission/credential-boundary.service.ts';
import { createGateCredentialRepository } from '../../../src/domains/admission/gate-credential.repository.ts';
import { createPrivateCallMediaRepository } from '../../../src/domains/admission/private-call-media.repository.ts';
import { createPrivateCallOwnerRepository } from '../../../src/domains/admission/private-call-owner.repository.ts';
import { createLogger } from '../../../src/lib/logger.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { createTestDatabase } from '../../db-harness.ts';
import {
  acceptFirstFriendRequest,
  registerAccount,
  request,
  sendFriendRequest,
  socketDir
} from '../../fakes/server-process.ts';
import { openWs, sendRawWs, waitForWsType, type WsSession } from '../../ws-harness.ts';

test(
  'authenticated private media routes authorize only the bound call seat and track sources',
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const { pool, databaseUrl, cleanup } = await createTestDatabase(t);
    const db = kyselyOn(pool);
    const ownerRepo = createPrivateCallOwnerRepository(db);
    const mediaRepo = createPrivateCallMediaRepository(db);
    const secret = 'private-media-routes-credential-secret';
    const boundary = createCredentialBoundaryService({ roomStore: createGateCredentialRepository({ db }), secret });
    const participants = new Map<string, ParticipantInfo>();
    const getParticipant = (identity: string) => {
      const participant = participants.get(identity);
      if (!participant) throw new ServerError('twirp', 'participant does not exist', 404, 'not_found');
      return participant;
    };
    t.mock.method(RoomServiceClient.prototype, 'getParticipant', async (_room: string, identity: string) =>
      getParticipant(identity)
    );
    t.mock.method(
      RoomServiceClient.prototype,
      'updateParticipant',
      async (_room: string, identity: string, options?: string | UpdateParticipantOptions) => {
        const participant = getParticipant(identity);
        assert.ok(typeof options === 'object' && options.permission);
        participant.permission = new ParticipantPermission(options.permission);
        return participant;
      }
    );
    t.mock.method(RoomServiceClient.prototype, 'removeParticipant', async (_room: string, identity: string) => {
      participants.delete(identity);
    });
    const logger = createLogger({ name: 'api', env: { LOG_LEVEL: 'silent' } });
    const runtime = createApiRuntime({
      env: {
        NODE_ENV: 'test',
        VOICE_CALLS_ENABLED: 'true',
        RING_RATE_LIMIT: '0',
        AUTH_RATE_LIMIT: '0',
        NATIVE_VOICE_STAGE: 'receive',
        NATIVE_VOICE_PRIVATE_CALL_V1: '1',
        NATIVE_VOICE_MIXED_V1: '1',
        LIVEKIT_INTERNAL_URL: 'ws://127.0.0.1:7880',
        LIVEKIT_GATE_PUBLIC_URL: 'wss://gate.example.test',
        LIVEKIT_API_KEY: 'test-key',
        LIVEKIT_API_SECRET: 'private-media-routes-livekit-secret',
        LIVEKIT_GATE_SECRET: secret
      }
    });
    runtime.services.connect({ databaseUrl, logger });
    const server = runtime.createServer({ logger });
    const { dir, socketPath } = socketDir('private-media-routes-');
    const sockets: WsSession[] = [];
    t.after(async () => {
      try {
        for (const socket of sockets) socket.ws.terminate();
        await server.app.close();
        await runtime.closeStores(logger);
        await rm(dir, { force: true, recursive: true });
      } finally {
        await cleanup();
      }
    });
    await new Promise<void>((resolve, reject) =>
      server.listen(socketPath, (error?: Error) => (error ? reject(error) : resolve()))
    );

    async function account(login: string) {
      const cookie = await registerAccount(socketPath, login);
      const { body } = await request(socketPath, { pathname: '/api/auth/me', cookie }, Me);
      assert.ok(body.user);
      const socket = openWs(socketPath, {
        cookie,
        headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) VoiceRoomDesktop/9.9.9 Electron/41.0.0' }
      });
      sockets.push(socket);
      await socket.ready;
      return { cookie, socket, id: body.user.id };
    }

    const alice = await account('route-media-alice');
    const bob = await account('route-media-bob');
    await sendFriendRequest(socketPath, alice.cookie, 'route-media-bob');
    await acceptFirstFriendRequest(socketPath, bob.cookie);
    const forPost = (pathname: string, cookie: string, body: object) => ({ method: 'POST', pathname, cookie, body });
    const opened = await request(
      socketPath,
      forPost('/api/call-rings', alice.cookie, { peerUserId: bob.id, clientRequestId: randomUUID() }),
      CallAnswer
    );
    const callId = opened.body.call.id;

    async function enter(socket: WsSession, answer: CallAnswer) {
      const seat = answer.voiceAdmission;
      assert.ok(seat);
      const id = randomUUID();
      sendRawWs(socket.ws, { id, type: 'call.voice.join', payload: { callId, seatToken: seat.seatToken } });
      const snapshot = await waitForWsType(socket.frames, 'room.snapshot', (frame) => frame.id === id);
      assert.equal(snapshot.payload.roomId, seat.roomId);
      return seat;
    }

    const aliceSeat = await enter(alice.socket, opened.body);
    const accepted = await request(
      socketPath,
      forPost('/api/call-rings/' + callId + '/actions', bob.cookie, {
        action: 'accept',
        expectedAttempt: 1,
        clientRequestId: randomUUID()
      }),
      CallAnswer
    );
    const bobSeat = await enter(bob.socket, accepted.body);
    const nativePath = '/api/call-rings/' + callId + '/native-voice';
    async function signedClaims(url: string) {
      const credential = new URL(url).searchParams.get('vr_gate_credential');
      assert.ok(credential);
      const verified = await boundary.authorizeCredential(credential);
      assert.ok(verified.ok);
      return verified.claims;
    }
    async function activateOwner(cookie: string, seatToken: string) {
      const bootstrap = await request(
        socketPath,
        forPost(nativePath, cookie, { seatToken, e2ee: 1, optIn: true, mixed: 1, operationId: randomUUID() }),
        PrivateCallBootstrap
      );
      assert.equal(bootstrap.status, 200);
      const { body } = bootstrap;
      assert.equal(await ownerRepo.consumeForward(await signedClaims(body.url)), true);
      participants.set(
        body.identity,
        new ParticipantInfo({
          sid: 'PA_' + randomUUID(),
          identity: body.identity,
          attributes: {
            'vr.private.call': callId,
            'vr.private.peer': body.peer,
            'vr.private.generation': body.generation
          },
          permission: new ParticipantPermission({ canSubscribe: true, canUpdateMetadata: true })
        })
      );
      const proof = { seatToken, e2ee: 1, generation: body.generation };
      assert.equal((await request(socketPath, forPost(nativePath + '/activate', cookie, proof))).status, 200);
      return proof;
    }

    const aliceProof = await activateOwner(alice.cookie, aliceSeat.seatToken);
    const bobProof = await activateOwner(bob.cookie, bobSeat.seatToken);
    const path = nativePath + '/media';
    const body = { ...aliceProof, operationId: randomUUID(), sources: ['camera', 'screen_share'] };
    assert.equal((await request(socketPath, forPost(path, bob.cookie, body))).status, 404);
    assert.equal(
      (await request(socketPath, forPost(path, alice.cookie, { ...body, sources: ['screen_share_audio'] }))).body.code,
      'private_media_sources'
    );
    const admitted = await request(socketPath, forPost(path, alice.cookie, body), PrivateCallMediaAdmission);
    assert.equal(admitted.status, 200);
    assert.equal(admitted.headers['cache-control'], 'no-store');
    const child = admitted.body;
    const childProof = { ...aliceProof, mediaLeaseId: child.mediaLeaseId };
    assert.equal(
      (await request(socketPath, forPost(path + '/activate', alice.cookie, childProof))).body.code,
      'private_media_pending'
    );
    const claims = await signedClaims(child.url);
    assert.equal(await mediaRepo.consumeForward(claims), true);
    assert.ok(claims.remoteOwner);
    const publisher = new ParticipantInfo({
      sid: 'PA_' + randomUUID(),
      identity: child.identity,
      attributes: {
        'vr.private.call': callId,
        'vr.private.peer': bobSeat.peerId,
        'vr.private.remote-owner': claims.remoteOwner,
        'vr.media.owner': child.ownerLeaseId,
        'vr.media.lease': child.mediaLeaseId
      },
      permission: new ParticipantPermission({ canSubscribe: true })
    });
    participants.set(child.identity, publisher);
    const fromAlice = async (action: 'activate' | 'renew' | 'retire') => {
      const response = await request(
        socketPath,
        forPost(path + '/' + action, alice.cookie, childProof),
        NativeVoiceMediaAcknowledgement
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers['cache-control'], 'no-store');
      return response.body;
    };
    assert.equal((await fromAlice('activate')).mediaLeaseId, child.mediaLeaseId);
    assert.deepEqual(publisher.permission?.canPublishSources, [TrackSource.CAMERA, TrackSource.SCREEN_SHARE]);
    assert.equal(publisher.permission?.canPublishData, false);
    assert.equal(publisher.permission?.canUpdateMetadata, false);
    const renewal = await fromAlice('renew');
    const mapping = async () =>
      (await request(socketPath, forPost(path + '/mapping', bob.cookie, bobProof), PrivateCallMediaMapping)).body
        .remote;
    assert.deepEqual(await mapping(), {
      identity: child.identity,
      mediaLeaseId: child.mediaLeaseId,
      sources: body.sources,
      expiresAt: renewal.expiresAt,
      generation: aliceProof.generation,
      remoteGeneration: bobProof.generation
    });
    await fromAlice('retire');
    assert.equal(await mapping(), null);
    assert.equal(participants.has(child.identity), false);
    assert.deepEqual(
      [
        (await request(socketPath, forPost(path + '/renew', alice.cookie, childProof))).body.code,
        (await request(socketPath, forPost(path, alice.cookie, body))).body.code
      ],
      ['private_media_stale', 'private_media_stale']
    );
  }
);
