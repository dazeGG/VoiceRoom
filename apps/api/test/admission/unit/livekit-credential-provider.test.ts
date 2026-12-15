import test from 'node:test';
import assert from 'node:assert/strict';
import { TokenVerifier, TrackSource } from 'livekit-server-sdk';
import { randomUUID } from 'node:crypto';
import { nativeVoiceMediaIdentity } from '@voiceroom/shared/validation';
import type { NativeVoiceMediaSource } from '@voiceroom/shared/contracts/admission';
import { createLiveKit } from '../../../src/app/livekit.ts';

import { Type } from 'typebox';
import {
  createCredentialBoundaryService,
  type CredentialIssue,
  type GateRoomStore
} from '../../../src/domains/admission/credential-boundary.service.ts';
import { createGateCredentialSigner } from '../../../src/domains/admission/gate-credential-signer.ts';
import { verifyAccessTokenBinding } from '../../../src/domains/admission/livekit-token-binding.mts';
import { fake } from '../../fakes/index.ts';
import { createLiveKitCredentialProvider } from '../../../src/domains/admission/livekit-credential-provider.ts';
import { checked } from '../../helpers/checked.ts';
import { mistyped } from '../../helpers/mistyped.ts';

type AdmissionInput = NonNullable<Parameters<ReturnType<typeof createLiveKitCredentialProvider>['issueAdmission']>[0]>;

const JwtPayload = Type.Object({ video: Type.Object({ canPublishSources: Type.Array(Type.String()) }) });

test('one transfer reconstructs the same account-bound read-only bootstrap after a retry', async () => {
  const signer = createGateCredentialSigner({ secret: 'owner-gate-test-'.repeat(3) });
  const leaseId = 'c0d7105f-851e-4e31-b23c-52438dfc5241';
  const identity = 'peer-123#owner.c0d7105f851e4e31b23c52438dfc5241';
  const roomStore = fake<GateRoomStore>({
    async verifyLiveKitGateCredential(input) {
      assert.equal(input?.peerId, identity);
      assert.equal(input?.principalEpoch, 3);
      return { status: 'allowed' };
    }
  });
  const boundary = createCredentialBoundaryService({ roomStore, signer });
  const media = { region: 'spb' as const, revision: 3 };
  const target = {
    ...media,
    enabled: true,
    gateUrl: 'wss://gate.test',
    apiKey: 'key',
    apiSecret: 'secret',
    gateSecret: '',
    adminUrl: 'http://internal',
    url: 'ws://internal',
    roomName: 'voice-room-room-1~3'
  };
  const provider = createLiveKitCredentialProvider({ boundary, resolveTarget: async () => target });
  const issuedAt = new Date();
  const input = {
    roomId: 'room-1',
    peerId: 'peer-123',
    accountId: 'user-1',
    leaseId,
    issuedAt,
    expiresAt: new Date(+issuedAt + 60_000),
    media,
    epoch: 3
  };
  const result = await provider.ownerBootstrap(input);
  assert.deepEqual(await provider.ownerBootstrap(input), result);
  assert.equal(result.gateCredentialId, leaseId);
  assert.equal(result.ttlSeconds, 60);
  const credential = new URL(result.url).searchParams.get('vr_gate_credential');
  assert.ok(credential);
  assert.equal(result.gateCredentialHash, signer.hash(credential));
  const decision = await boundary.authorizeCredential(credential);
  assert.ok(decision.ok);
  assert.equal(decision.claims.owner, true);
  assert.equal(decision.claims.exp, null);
  const token = await new TokenVerifier('key', 'secret').verify(result.token);
  assert.equal(token.sub, identity);
  assert.deepEqual(token.attributes, { 'vr.owner.lease': leaseId });
  assert.equal(token.video?.canPublish, false);
  assert.deepEqual(token.video?.canPublishSources, []);
  assert.deepEqual(
    verifyAccessTokenBinding({
      claims: decision.claims,
      headers: { authorization: 'Bearer ' + result.token },
      roomRevision: 3
    }),
    { ok: true }
  );
  await assert.rejects(provider.ownerBootstrap({ ...input, media: { ...media, revision: 0 } }), /assignment/);
  await assert.rejects(provider.ownerBootstrap({ ...input, peerId: 'other#owner.foreign' }), /Invalid/);
});

test('private call bootstrap binds a read-only admission to two seats and its own credential version', async () => {
  const signer = createGateCredentialSigner({ secret: 'private-call-fixture-'.repeat(3) });
  const boundary = createCredentialBoundaryService({ roomStore: fake<GateRoomStore>(), signer });
  const provider = createLiveKitCredentialProvider({
    boundary,
    apiKey: 'key',
    apiSecret: 'secret',
    gateUrl: 'wss://gate',
    roomPrefix: 'custom-'
  });
  const issuedAt = new Date();
  const input = {
    callId: 'a00a74cb-5083-4f07-8599-9100df8a40d8',
    roomId: 'call-room',
    peerId: 'c-' + '1'.repeat(32),
    remotePeerId: 'c-' + '2'.repeat(32),
    accountId: 'alice',
    leaseId: 'e88d802c-12b9-4aea-a67e-f65ce519ab49',
    issuedAt,
    expiresAt: new Date(+issuedAt + 60000),
    epoch: 0
  };
  const admission = await provider.privateCallBootstrap(input);
  assert.deepEqual(await provider.privateCallBootstrap(input), admission);
  const credential = new URL(admission.url).searchParams.get('vr_gate_credential');
  assert.ok(credential);
  assert.match(credential, /^vrg2c\./);
  assert.equal(signer.hash(credential), admission.gateCredentialHash);
  assert.deepEqual(signer.verify(credential.replace(/^vrg2c/, 'vrg1')), { ok: false, code: 'bad_signature' });
  const verified = signer.verify(credential);
  assert.ok(verified.ok);
  assert.equal(verified.claims.exp, +input.expiresAt);
  const token = await new TokenVerifier('key', 'secret').verify(admission.token);
  assert.equal(token.sub, input.peerId);
  assert.equal(token.video?.room, 'custom-call-room');
  assert.deepEqual(token.attributes, {
    'vr.private.call': input.callId,
    'vr.private.peer': input.remotePeerId,
    'vr.private.generation': input.leaseId.replaceAll('-', '')
  });
  const bind = (jwt: string) =>
    verifyAccessTokenBinding({
      claims: verified.claims,
      headers: { authorization: 'Bearer ' + jwt },
      roomPrefix: 'custom-'
    });
  assert.deepEqual(bind(admission.token), { ok: true });
  const altered = Buffer.from(JSON.stringify({ ...token, video: { ...token.video, canPublish: true } })).toString(
    'base64url'
  );
  assert.deepEqual(bind('a.' + altered + '.b'), { ok: false, code: 'private_call_mismatch' });
  assert.deepEqual(
    verifyAccessTokenBinding({
      claims: { ...verified.claims, remotePeer: input.peerId },
      headers: { authorization: 'Bearer ' + admission.token },
      roomPrefix: 'custom-'
    }),
    { ok: false, code: 'private_call_mismatch' }
  );
  await assert.rejects(provider.privateCallBootstrap({ ...input, remotePeerId: input.peerId }), /Invalid/);
});

test('private media bootstrap authenticates both parent generations and denies broadened SFU permissions', async () => {
  const signer = createGateCredentialSigner({ secret: 'private-media-fixture-'.repeat(3) });
  const input = {
    callId: randomUUID(),
    roomId: 'private-room',
    peerId: 'c-' + '1'.repeat(32),
    remotePeerId: 'c-' + '2'.repeat(32),
    accountId: 'alice',
    leaseId: randomUUID(),
    issuedAt: new Date(),
    expiresAt: new Date(Date.now() + 60_000),
    epoch: 4,
    mixed: {
      localOwner: randomUUID(),
      remoteOwner: randomUUID(),
      sources: ['screen_share', 'screen_share_audio'] satisfies NativeVoiceMediaSource[]
    }
  };
  const identity = nativeVoiceMediaIdentity(input.peerId, input.leaseId);
  const store = fake<GateRoomStore>({
    async verifyLiveKitGateCredential(args) {
      assert.equal(args?.peerId, identity);
      return { status: 'allowed' };
    }
  });
  const boundary = createCredentialBoundaryService({ roomStore: store, signer });
  const provider = createLiveKitCredentialProvider({
    boundary,
    apiKey: 'key',
    apiSecret: 'secret',
    gateUrl: 'wss://gate',
    roomPrefix: 'private-'
  });
  const result = await provider.privateCallBootstrap(input);
  assert.deepEqual(await provider.privateCallBootstrap(input), result);
  const credential = new URL(result.url).searchParams.get('vr_gate_credential');
  assert.ok(credential);
  assert.ok(credential.startsWith('vrg2cm.'));
  assert.equal(signer.verify(credential.replace('vrg2cm.', 'vrg2m.')).ok, false);
  const decision = await boundary.authorizeCredential(credential);
  assert.ok(decision.ok);
  assert.equal(decision.claims.mediaOwner, input.mixed.localOwner);
  assert.equal(decision.claims.remoteOwner, input.mixed.remoteOwner);
  assert.equal(decision.claims.privateCall, input.callId);
  assert.deepEqual(decision.claims.mediaSources, input.mixed.sources);
  const token = await new TokenVerifier('key', 'secret').verify(result.token);
  assert.equal(token.sub, identity);
  assert.equal(token.video?.canPublish, false);
  assert.equal(token.video?.canUpdateOwnMetadata, false);
  const bind = (value: string) =>
    verifyAccessTokenBinding({
      claims: decision.claims,
      headers: { authorization: 'Bearer ' + value },
      roomPrefix: 'private-'
    });
  assert.deepEqual(bind(result.token), { ok: true });
  const encode = (value: object) => 'a.' + Buffer.from(JSON.stringify(value)).toString('base64url') + '.b';
  for (const change of [
    { attributes: { ...token.attributes, 'vr.private.remote-owner': randomUUID() } },
    { attributes: { ...token.attributes, 'vr.private.call': randomUUID() } },
    { attributes: { ...token.attributes, 'vr.private.peer': input.peerId } },
    { video: { ...token.video, canPublish: true } },
    { video: { ...token.video, canPublishSources: ['microphone'] } },
    { video: { ...token.video, canUpdateOwnMetadata: true } },
    { video: { ...token.video, canPublishData: true } }
  ])
    assert.deepEqual(bind(encode({ ...token, ...change })), { ok: false, code: 'media_mismatch' });
});

function mixedFixture(port = '7880') {
  const signer = createGateCredentialSigner({ secret: 'mixed-test-secret-'.repeat(3) });
  const boundary = createCredentialBoundaryService({ roomStore: fake<GateRoomStore>(), signer });
  const api = createLiveKit(
    { LIVEKIT_GATE_PUBLIC_URL: 'wss://gate.test', LIVEKIT_GATE_SECRET: 'unused', LIVEKIT_ROOM_PREFIX: 'voice-room-' },
    { LIVEKIT_INTERNAL_URL: 'ws://127.0.0.1:' + port, LIVEKIT_API_KEY: 'devkey', LIVEKIT_API_SECRET: 'secret' },
    () => ({ error() {} })
  );
  const media = { region: 'spb' as const, revision: 0 };
  const provider = createLiveKitCredentialProvider({ boundary, resolveTarget: api.resolveTarget });
  const issuedAt = new Date();
  const input = {
    roomId: randomUUID(),
    peerId: 'peer-123',
    accountId: 'alice',
    leaseId: randomUUID(),
    ownerId: randomUUID(),
    issuedAt,
    expiresAt: new Date(+issuedAt + 60000),
    epoch: 0,
    media
  };
  return { api, input, provider, signer };
}

test('mixed child signs its permitted source set and always bootstraps read-only', async () => {
  const { input, provider, signer } = mixedFixture();
  const sources: NativeVoiceMediaSource[] = ['camera', 'screen_share'];
  const admission = await provider.mixedBootstrap({ ...input, sources });
  assert.deepEqual(admission, await provider.mixedBootstrap({ ...input, sources }));
  const credential = new URL(admission.url).searchParams.get('vr_gate_credential');
  assert.ok(credential);
  assert.match(credential, /^vrg2m\./);
  assert.equal(signer.verify(credential.replace('vrg2m.', 'vrg1.')).ok, false);
  const claims = signer.verify(credential);
  assert.ok(claims.ok);
  assert.equal(claims.claims.mediaOwner, input.ownerId);
  assert.deepEqual(claims.claims.mediaSources, sources);
  assert.equal(claims.claims.exp, null);
  const jwt = await new TokenVerifier('devkey', 'secret').verify(admission.token);
  assert.equal(jwt.sub, nativeVoiceMediaIdentity(input.peerId, input.leaseId));
  assert.deepEqual(jwt.attributes, { 'vr.media.owner': input.ownerId, 'vr.media.lease': input.leaseId });
  assert.deepEqual(jwt.video, {
    room: admission.room,
    roomJoin: true,
    canSubscribe: true,
    canPublish: false,
    canPublishData: false,
    canPublishSources: [],
    canUpdateOwnMetadata: false,
    hidden: false
  });
  const bind = (token: string) =>
    verifyAccessTokenBinding({ claims: claims.claims, headers: { authorization: 'Bearer ' + token } });
  assert.deepEqual(bind(admission.token), { ok: true });
  const changed = Buffer.from(
    JSON.stringify({ ...jwt, video: { ...jwt.video, canPublish: true, canPublishSources: ['camera'] } })
  ).toString('base64url');
  assert.deepEqual(bind('a.' + changed + '.b'), { ok: false, code: 'media_mismatch' });
  await assert.rejects(
    provider.mixedBootstrap({ ...input, sources: mistyped<NativeVoiceMediaSource[]>(['microphone']) }),
    /Invalid/
  );
  await assert.rejects(provider.mixedBootstrap({ ...input, sources: ['camera', 'camera'] }), /Invalid/);
  const observer = await provider.mixedBootstrap({ ...input, sources: [] });
  assert.equal((await new TokenVerifier('devkey', 'secret').verify(observer.token)).video?.canPublish, false);
});

test(
  'pinned LiveKit keeps a view-only child read-only and promotes the verified SID to exactly the requested sources',
  { skip: !process.env.TEST_MIXED_LIVEKIT_PORT, timeout: 15000 },
  async (t) => {
    const port = process.env.TEST_MIXED_LIVEKIT_PORT;
    assert.ok(port);
    const { api, input, provider } = mixedFixture(port);
    for (const sources of [
      [],
      ['camera'],
      ['camera', 'screen_share', 'screen_share_audio']
    ] satisfies NativeVoiceMediaSource[][]) {
      const seat = { ...input, leaseId: randomUUID(), sources };
      const identity = nativeVoiceMediaIdentity(seat.peerId, seat.leaseId);
      const admission = await provider.mixedBootstrap(seat);
      const socket = new WebSocket('ws://127.0.0.1:' + port + '/rtc?protocol=15&access_token=' + admission.token);
      t.after(() => socket.close());
      await new Promise<void>((resolve, reject) => {
        socket.addEventListener('message', () => resolve(), { once: true });
        socket.addEventListener('error', () => reject(new Error('LiveKit join failed')), { once: true });
      });
      const member = await api.ownerParticipant(seat.roomId, identity, seat.media);
      assert.equal(member.permission?.canPublish, false);
      assert.deepEqual(member.permission.canPublishSources, []);
      const promote = (sid: string) =>
        api.grantMediaSources(seat.roomId, seat.peerId, seat.media, seat.ownerId, seat.leaseId, sid, sources);
      await assert.rejects(promote('stale-sid'));
      if (sources.length) {
        const updated = await promote(member.sid);
        assert.equal(updated.sid, member.sid);
        assert.equal(updated.permission?.canPublishData, false);
        assert.equal(updated.permission.canUpdateMetadata, false);
        assert.deepEqual(
          updated.permission.canPublishSources,
          sources.length === 1
            ? [TrackSource.CAMERA]
            : [TrackSource.CAMERA, TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO]
        );
      } else {
        await assert.rejects(promote(member.sid));
        assert.equal((await api.ownerParticipant(seat.roomId, identity, seat.media)).permission?.canPublish, false);
      }
      socket.close();
    }
  }
);

function jwtPayload(token: string) {
  return checked(
    JwtPayload,
    JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')),
    'the token payload'
  );
}

function issued(id: string, value: string) {
  return { status: 'issued' as const, credential: { id, value, expiresAt: 0, principalEpoch: 0 } };
}

test('livekit credential provider rejects missing admission input without issuing a gate credential', async () => {
  let calls = 0;
  const config = {
    apiKey: 'key',
    apiSecret: 'secret',
    boundary: {
      async issueCredential() {
        calls += 1;
        return { status: 'unavailable' as const, credential: null };
      }
    },
    gateUrl: 'ws://gate.example/rtc'
  };
  const admission: AdmissionInput = {
    roomId: 'room-1',
    livekitRoom: 'voice-room-room-1',
    peerId: 'peer-1',
    principal: { principalId: 'guest-1', principalType: 'guest' }
  };

  for (const key of ['apiKey', 'apiSecret', 'gateUrl']) {
    assert.deepEqual(await createLiveKitCredentialProvider({ ...config, [key]: '' }).issueAdmission(admission), {
      status: 'unavailable',
      admission: null
    });
  }
  for (const key of ['roomId', 'livekitRoom', 'peerId', 'principal']) {
    assert.deepEqual(await createLiveKitCredentialProvider(config).issueAdmission({ ...admission, [key]: null }), {
      status: 'unavailable',
      admission: null
    });
  }
  assert.equal(calls, 0);
});

test('livekit credential provider preserves boundary refusal without minting a LiveKit token', async () => {
  const provider = createLiveKitCredentialProvider({
    apiKey: 'key',
    apiSecret: 'secret',
    boundary: {
      async issueCredential() {
        // A refusal the provider does not interpret: it is passed on as is.
        return mistyped<CredentialIssue>({ status: 'revoked', credential: null });
      }
    },
    gateUrl: 'ws://gate.example/rtc'
  });

  assert.deepEqual(
    await provider.issueAdmission({
      roomId: 'room-1',
      livekitRoom: 'voice-room-room-1',
      peerId: 'peer-1',
      principal: { principalId: 'guest-1', principalType: 'guest' }
    }),
    { status: 'revoked', admission: null }
  );
});

test('livekit credential provider binds the signed gate credential to the public URL', async () => {
  const provider = createLiveKitCredentialProvider({
    apiKey: 'key',
    apiSecret: 'secret',
    boundary: {
      async issueCredential(input) {
        assert.deepEqual(input, {
          ownerCompatible: true,
          mixedCompatible: true,
          roomId: 'room-1',
          peerId: 'peer-1',
          principal: { principalId: 'user-1', principalType: 'account' }
        });
        return issued('credential-1', 'signed-gate-value');
      }
    },
    gateUrl: 'wss://gate.example/rtc?region=eu',
    tokenTtlSeconds: 120
  });

  const result = await provider.issueAdmission({
    ownerCompatible: true,
    mixedCompatible: true,
    roomId: 'room-1',
    livekitRoom: 'voice-room-room-1',
    peerId: 'peer-1',
    name: 'Ada',
    principal: { principalId: 'user-1', principalType: 'account' }
  });

  assert.equal(result.status, 'issued');
  assert.ok(result.admission);
  assert.equal(result.admission.gateCredentialId, 'credential-1');
  assert.equal(result.admission.room, 'voice-room-room-1');
  assert.equal(result.admission.ttlSeconds, 120);
  assert.equal(new URL(result.admission.url).pathname, '/');
  assert.equal(new URL(result.admission.url).searchParams.get('vr_gate_credential'), 'signed-gate-value');
  assert.equal(typeof result.admission.token, 'string');
  assert.equal(result.admission.token.split('.').length, 3);
});

test('a moved voice room is signed with the selected node key and generation on the same public gate', async () => {
  let credentialsIssued = 0;
  let revision = 4;
  const provider = createLiveKitCredentialProvider({
    apiKey: 'spb-key',
    apiSecret: 'spb-test-secret',
    gateUrl: 'wss://gate.example',
    boundary: {
      async issueCredential() {
        credentialsIssued += 1;
        return issued('credential-1', 'gate-pass');
      }
    },
    async resolveTarget(roomId) {
      assert.equal(roomId, 'room-1');
      return {
        adminUrl: 'http://moscow-media:7880',
        apiKey: 'msk-key',
        apiSecret: 'msk-test-secret',
        enabled: true,
        gateSecret: 'gate-secret',
        gateUrl: 'wss://gate.example',
        region: 'moscow',
        revision,
        roomName: `voice-room-room-1~${revision}`,
        url: 'ws://moscow-media:7880'
      };
    }
  });
  const input = {
    roomId: 'room-1',
    livekitRoom: 'voice-room-room-1',
    peerId: 'peer-1',
    principal: { principalType: 'account' as const, principalId: 'user-1' }
  };
  const result = await provider.issueAdmission(input);
  assert.equal(result.status, 'issued');
  assert.ok(result.admission);
  assert.equal(result.admission.room, 'voice-room-room-1~4');
  assert.equal(result.admission.url, 'wss://gate.example/?vr_gate_credential=gate-pass');
  const token = result.admission.token;
  assert.equal(
    (await new TokenVerifier('msk-key', 'msk-test-secret').verify(token)).video?.room,
    result.admission.room
  );
  await assert.rejects(new TokenVerifier('spb-key', 'spb-test-secret').verify(token));
  const companion = { id: 'companion', expiresAt: Date.now() + 5_000, sliding: true };
  const lease = await provider.issueAdmission({ ...input, companion, companionMedia: { region: 'moscow', revision } });
  assert.equal(lease.status, 'issued');
  const verifier = new TokenVerifier('msk-key', 'msk-test-secret');
  const claims = await verifier.verify(lease.admission.token);
  assert.equal(claims.sub, 'peer-1#voice.companion');
  assert.equal(claims.video?.room, 'voice-room-room-1~4');
  assert.equal(claims.video?.canPublish, false);
  await assert.rejects(new TokenVerifier('spb-key', 'spb-test-secret').verify(lease.admission.token));
  const admitted = { ...input, id: companion.id, livekitRoom: lease.admission.room };
  const refreshed = await provider.refreshCompanionToken(admitted);
  assert.ok(refreshed);
  assert.equal((await verifier.verify(refreshed)).video?.room, lease.admission.room);
  revision += 1;
  assert.equal(await provider.refreshCompanionToken(admitted), null);
  assert.equal(credentialsIssued, 2);
});

test('livekit credential provider clamps invalid token TTL to a safe minimum', async () => {
  const provider = createLiveKitCredentialProvider({
    apiKey: 'key',
    apiSecret: 'secret',
    boundary: {
      async issueCredential() {
        return issued('credential-2', 'signed-value-2');
      }
    },
    gateUrl: 'wss://gate.example/rtc',
    tokenTtlSeconds: 0
  });

  const result = await provider.issueAdmission({
    roomId: 'room-2',
    livekitRoom: 'voice-room-room-2',
    peerId: 'peer-2',
    principal: { principalId: 'guest-2', principalType: 'guest' }
  });

  assert.equal(result.status, 'issued');
  assert.ok(result.admission);
  assert.equal(result.admission.ttlSeconds, 6 * 60 * 60);
});

test('server-muted admission omits microphone publishing while preserving screen sharing', async () => {
  const provider = createLiveKitCredentialProvider({
    apiKey: 'key',
    apiSecret: 'secret',
    boundary: {
      async issueCredential() {
        return issued('credential-muted', 'signed-muted');
      }
    },
    gateUrl: 'wss://gate.example/rtc'
  });

  const result = await provider.issueAdmission({
    roomId: 'room-muted',
    livekitRoom: 'voice-room-muted',
    peerId: 'peer-muted',
    principal: { principalId: 'user-muted', principalType: 'account' },
    canPublishMicrophone: false
  });

  assert.ok(result.admission);
  const sources = jwtPayload(result.admission.token).video.canPublishSources;
  assert.equal(sources.includes('microphone'), false, 'microphone TrackSource is absent');
  assert.equal(sources.includes('screen_share'), true, 'screen-share TrackSource remains allowed');
  assert.equal(sources.includes('screen_share_audio'), true, 'screen-share audio TrackSource remains allowed');
  assert.equal(sources.includes('camera'), true, 'a server-muted peer can still turn the camera on');
});

test('widget media grant contains the screen and preserves server mute', async () => {
  const provider = createLiveKitCredentialProvider({
    apiKey: 'key',
    apiSecret: 'secret',
    gateUrl: 'wss://gate.example',
    boundary: {
      async issueCredential() {
        return issued('widget-credential', 'widget-value');
      }
    }
  });
  for (const muted of [false, true]) {
    const result = await provider.issueAdmission({
      roomId: 'widget',
      surface: 'widget',
      livekitRoom: 'voice-widget',
      peerId: 'guest',
      principal: { principalType: 'guest', principalId: 'guest' },
      canPublishScreen: true,
      canPublishMicrophone: !muted
    });
    assert.equal(result.status, 'issued');
    assert.ok(result.admission);
    assert.deepEqual(jwtPayload(result.admission.token).video.canPublishSources, [
      ...(muted ? [] : ['microphone']),
      'camera',
      'screen_share',
      'screen_share_audio'
    ]);
  }
});

test('only an E2EE call token may update its own participant attributes', async () => {
  const provider = createLiveKitCredentialProvider({
    apiKey: 'key',
    apiSecret: 'secret',
    gateUrl: 'wss://gate.example',
    boundary: {
      async issueCredential(input) {
        assert.equal(input.ownerCompatible, undefined);
        assert.equal(input.mixedCompatible, undefined);
        return issued('call-credential', 'call-value');
      }
    }
  });
  const Grant = Type.Object({ video: Type.Object({ canUpdateOwnMetadata: Type.Optional(Type.Boolean()) }) });
  const grant = (token: string) =>
    checked(Grant, JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')), 'the grant').video
      .canUpdateOwnMetadata ?? false;
  const room = {
    roomId: 'call-room',
    livekitRoom: 'voice-call-room',
    peerId: 'c-peer',
    principal: { principalId: 'alice', principalType: 'account' as const }
  };
  const call = { ...room, call: true as const, ownerCompatible: true as const, mixedCompatible: true as const };

  const encrypted = await provider.issueAdmission({ ...call, e2ee: true });
  assert.ok(encrypted.admission);
  assert.equal(grant(encrypted.admission.token), true);

  const plain = await provider.issueAdmission(call);
  assert.ok(plain.admission);
  assert.equal(grant(plain.admission.token), false);

  const roomToken = await provider.issueAdmission(room);
  assert.ok(roomToken.admission);
  assert.equal(grant(roomToken.admission.token), false);

  assert.deepEqual(await provider.issueAdmission({ ...room, e2ee: true }), { status: 'unavailable', admission: null });
});

test('companion admission and refresh refuse a node that is off or a room that moved under them', async () => {
  let enabled = true;
  let region: 'spb' | 'moscow' = 'moscow';
  let revision = 2;
  const target = () => ({
    adminUrl: 'http://moscow-media:7880',
    apiKey: 'msk-key',
    apiSecret: 'msk-test-secret',
    enabled,
    gateSecret: 'gate-secret',
    gateUrl: 'wss://gate.example',
    region,
    revision,
    roomName: revision === 0 ? 'voice-room-room-1' : `voice-room-room-1~${revision}`,
    url: 'ws://moscow-media:7880'
  });
  const boundary = {
    async issueCredential() {
      return issued('credential-1', 'gate-pass');
    }
  };
  const provider = createLiveKitCredentialProvider({
    apiKey: 'spb-key',
    apiSecret: 'spb-test-secret',
    gateUrl: 'wss://gate.example',
    boundary,
    async resolveTarget() {
      return target();
    }
  });
  const input = {
    roomId: 'room-1',
    livekitRoom: 'voice-room-room-1',
    peerId: 'peer-1',
    principal: { principalType: 'account' as const, principalId: 'user-1' },
    companion: { id: 'companion', expiresAt: Date.now() + 5_000, sliding: true }
  };
  const refusal = { status: 'unavailable', admission: null };

  // The lease was taken for another region or revision than the room has now.
  assert.deepEqual(
    await provider.issueAdmission({ ...input, companionMedia: { region: 'spb', revision: 2 } }),
    refusal
  );
  assert.deepEqual(
    await provider.issueAdmission({ ...input, companionMedia: { region: 'moscow', revision: 1 } }),
    refusal
  );
  // The node the room is on is switched off.
  enabled = false;
  assert.deepEqual(
    await provider.issueAdmission({ ...input, companionMedia: { region: 'moscow', revision: 2 } }),
    refusal
  );
  assert.equal(
    await provider.refreshCompanionToken({
      roomId: 'room-1',
      livekitRoom: 'voice-room-room-1~2',
      peerId: 'peer-1',
      id: 'companion'
    }),
    null
  );
  enabled = true;
  region = 'spb';
  revision = 0;
  assert.equal(
    (await provider.issueAdmission({ ...input, companionMedia: { region: 'spb', revision: 0 } })).status,
    'issued'
  );
});

test('without a second node a companion is checked against the primary room and signed with its key', async () => {
  const provider = createLiveKitCredentialProvider({
    apiKey: 'spb-key',
    apiSecret: 'spb-test-secret',
    gateUrl: 'wss://gate.example',
    boundary: {
      async issueCredential() {
        return issued('credential-1', 'gate-pass');
      }
    }
  });
  const input = {
    roomId: 'room-1',
    livekitRoom: 'voice-room-room-1',
    peerId: 'peer-1',
    principal: { principalType: 'account' as const, principalId: 'user-1' },
    companion: { id: 'companion', expiresAt: Date.now() + 5_000, sliding: true }
  };

  assert.deepEqual(await provider.issueAdmission({ ...input, companionMedia: { region: 'moscow', revision: 0 } }), {
    status: 'unavailable',
    admission: null
  });
  assert.deepEqual(await provider.issueAdmission({ ...input, companionMedia: { region: 'spb', revision: 3 } }), {
    status: 'unavailable',
    admission: null
  });
  const lease = await provider.issueAdmission({ ...input, companionMedia: { region: 'spb', revision: 0 } });
  assert.equal(lease.status, 'issued');
  const refreshed = await provider.refreshCompanionToken({
    roomId: 'room-1',
    livekitRoom: 'voice-room-room-1',
    peerId: 'peer-1',
    id: 'companion'
  });
  assert.ok(refreshed);
  assert.equal(
    (await new TokenVerifier('spb-key', 'spb-test-secret').verify(refreshed)).video?.room,
    'voice-room-room-1'
  );

  const keyless = createLiveKitCredentialProvider({
    apiKey: '',
    apiSecret: 'spb-test-secret',
    gateUrl: 'wss://gate.example',
    boundary: {
      async issueCredential() {
        return issued('credential-1', 'gate-pass');
      }
    }
  });
  assert.equal(
    await keyless.refreshCompanionToken({
      roomId: 'room-1',
      livekitRoom: 'voice-room-room-1',
      peerId: 'peer-1',
      id: 'companion'
    }),
    null
  );
});

test('widget admission signs the assigned media revision with the selected server key', async () => {
  const provider = createLiveKitCredentialProvider({
    apiKey: 'spb-key',
    apiSecret: 'spb-secret',
    gateUrl: 'wss://gate.example',
    boundary: {
      async issueCredential() {
        return issued('widget-id', 'widget-pass');
      }
    },
    async resolveTarget() {
      return {
        enabled: true,
        apiKey: 'msk-key',
        apiSecret: 'msk-secret',
        gateUrl: 'wss://gate.example',
        gateSecret: 'gate-secret',
        adminUrl: 'http://msk:7880',
        url: 'ws://msk:7880',
        region: 'moscow',
        revision: 3,
        roomName: 'voice-widget~3'
      };
    }
  });
  const result = await provider.issueAdmission({
    roomId: 'widget',
    livekitRoom: 'voice-widget',
    peerId: 'peer',
    principal: { principalType: 'guest', principalId: 'guest' },
    surface: 'widget'
  });
  assert.equal(result.status, 'issued');
  assert.ok(result.admission);
  assert.equal(result.admission.room, 'voice-widget~3');
  assert.equal(
    (await new TokenVerifier('msk-key', 'msk-secret').verify(result.admission.token)).video?.room,
    'voice-widget~3'
  );
  await assert.rejects(new TokenVerifier('spb-key', 'spb-secret').verify(result.admission.token));
});
