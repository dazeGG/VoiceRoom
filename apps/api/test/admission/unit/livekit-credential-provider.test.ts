import test from 'node:test';
import assert from 'node:assert/strict';
import { TokenVerifier } from 'livekit-server-sdk';

import { Type } from 'typebox';
import type { CredentialIssue } from '../../../src/domains/admission/credential-boundary.service.ts';
import { createLiveKitCredentialProvider } from '../../../src/domains/admission/livekit-credential-provider.ts';
import { checked } from '../../helpers/checked.ts';
import { mistyped } from '../../helpers/mistyped.ts';

type AdmissionInput = NonNullable<Parameters<ReturnType<typeof createLiveKitCredentialProvider>['issueAdmission']>[0]>;

const JwtPayload = Type.Object({ video: Type.Object({ canPublishSources: Type.Array(Type.String()) }) });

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

test('widget media grant contains microphone/camera only and preserves server mute', async () => {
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
      livekitRoom: 'voice-widget',
      peerId: 'guest',
      principal: { principalType: 'guest', principalId: 'guest' },
      canPublishScreen: false,
      canPublishMicrophone: !muted
    });
    assert.equal(result.status, 'issued');
    assert.ok(result.admission);
    assert.deepEqual(
      jwtPayload(result.admission.token).video.canPublishSources,
      muted ? ['camera'] : ['microphone', 'camera']
    );
  }
});

test('only an E2EE call token may update its own participant attributes', async () => {
  const provider = createLiveKitCredentialProvider({
    apiKey: 'key',
    apiSecret: 'secret',
    gateUrl: 'wss://gate.example',
    boundary: {
      async issueCredential() {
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
  const call = { ...room, call: true as const };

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
