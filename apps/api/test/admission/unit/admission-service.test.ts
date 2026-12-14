// Branch-by-branch proofs for LiveKit media admission (domains/admission).
// Every refusal the client can see, every credential that must be revoked on
// the way out, and the LiveKit admin calls behind kick, ban and server mute.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ServerError, TrackSource } from 'livekit-server-sdk';

import {
  createAdmissionService,
  revokeIssuedAdmission,
  type AdmissionDeps,
  type AdmissionRequest,
  type AdmissionResult,
  type CredentialBoundary,
  type CredentialProvider,
  type RefusalReason
} from '../../../src/domains/admission/admission.service.ts';
import type { GatePrincipal } from '../../../src/domains/admission/gate-principal.ts';
import {
  createLiveKitAdmin,
  type LiveKitAdminClient,
  isLiveKitParticipantAlreadyGone,
  isNativeVoiceParticipantAbsent,
  NATIVE_VOICE_ADMIN_TIMEOUT_SECONDS,
  removeNativeVoiceParticipant,
  resolveServerMutePermission
} from '../../../src/domains/admission/livekit-admin.ts';
import {
  liveKitHttpUrl,
  readLiveKitConfig,
  type LiveKitConfig
} from '../../../src/domains/admission/livekit-config.ts';
import { tokensMatch } from '../../../src/platform/crypto/tokens-match.ts';
import { fieldOf } from '../../../src/platform/record.ts';
import { fake, recordingLogger } from '../../fakes/index.ts';

const ENABLED: LiveKitConfig = {
  adminUrl: 'http://livekit:7880',
  apiKey: 'k',
  apiSecret: 's',
  enabled: true,
  gateSecret: 'x'.repeat(32),
  gateUrl: 'wss://gate',
  url: 'ws://livekit:7880'
};
const PRINCIPAL: GatePrincipal = { principalType: 'guest', principalId: 'room-1:guest-1' };

function quietLog() {
  const log = recordingLogger();
  const at = (level: string) => log.records.filter((record) => record.level === level);
  return { entries: { warn: () => at('warn'), error: () => at('error') }, log };
}

// The admission issued by a result the test expects to be issued.
function issued(result: AdmissionResult) {
  assert.equal(result.status, 'issued');
  assert.ok('admission' in result);
  return result.admission;
}

function setup(overrides: Partial<AdmissionDeps> = {}, accountUserId: string | null = null) {
  const roster = {
    sessionToken: 'token-token-token',
    accountUserId,
    gateGuestPrincipalId: 'guest-1',
    transportId: 'transport-1'
  };
  const calls = {
    issued: new Array<Parameters<CredentialProvider['issueAdmission']>[0]>(),
    revokedCredentials: new Array<string | undefined>(),
    revokedPrincipals: new Array<unknown>(),
    persisted: new Array<unknown>(),
    failures: 0
  };
  let muted = false;
  const deps: AdmissionDeps = {
    maxRoomPeers: 12,
    livekitConfig: () => ENABLED,
    credentialProvider: () => ({
      async issueAdmission(input) {
        calls.issued.push(input);
        return {
          status: 'issued',
          admission: {
            gateCredentialId: `cred-${calls.issued.length}`,
            room: input.livekitRoom,
            token: 'jwt',
            ttlSeconds: 600,
            url: 'wss://gate/?c'
          }
        };
      }
    }),
    credentialBoundary: () => ({
      async revokeCredential(input) {
        calls.revokedCredentials.push(input.credentialId);
        return { status: 'revoked' };
      },
      async revokePrincipal(input) {
        calls.revokedPrincipals.push(input);
      }
    }),
    store: () => ({
      async getOrCreatePeerIdentity() {
        return { status: 'created', identity: { id: 'guest-1' } };
      },
      normalizeGatePrincipal: () => PRINCIPAL,
      async isRoomServerMuted() {
        return muted;
      }
    }),
    roomExists: async () => true,
    findRoomBan: async () => null,
    waitForRosterPeer: async () => ({ ...roster }),
    currentRosterPeer: () => ({ ...roster }),
    memberships: () => ({
      service: {
        async persistSuccessfulAdmission(input) {
          calls.persisted.push(input);
          return { status: 'active' };
        }
      }
    }),
    roomName: (roomId) => `voice-room-${roomId}`,
    recordRevokeFailure: () => {
      calls.failures += 1;
    },
    ...overrides
  };
  return {
    calls,
    deps,
    setMuted: (value: boolean) => {
      muted = value;
    },
    service: createAdmissionService(deps)
  };
}

function request(extra: Partial<AdmissionRequest> = {}): AdmissionRequest {
  return {
    roomId: 'room-1',
    peerId: 'peer-1',
    sessionToken: 'token-token-token',
    name: 'Guest',
    user: null,
    clientIp: '203.0.113.1',
    log: quietLog().log,
    ...extra
  };
}

test('a roster peer with a matching token is admitted with the microphone', async () => {
  const { service, calls } = setup();
  assert.equal(issued(await service.admit(request())).token, 'jwt');
  assert.equal(calls.issued[0]?.canPublishMicrophone, true);
  assert.equal(calls.issued[0].livekitRoom, 'voice-room-room-1');
  assert.deepEqual(calls.revokedCredentials, []);
});

test('a canonical admission never takes an SFU-only identity', async () => {
  const { service, calls } = setup();
  for (const peerId of ['peer-1#voice.0123456789abcdef', 'peer-1#anything']) {
    assert.deepEqual(await service.admit(request({ peerId })), { status: 'refused', reason: 'invalid_request' });
  }
  assert.deepEqual(calls.issued, []);
});

test('refusals before anything is issued', async () => {
  const cases: Array<[Partial<AdmissionDeps>, RefusalReason]> = [
    [{ roomExists: async () => false }, 'room_not_found'],
    [{ findRoomBan: async () => ({ id: 'ban' }) }, 'room_banned'],
    [{ waitForRosterPeer: async () => null }, 'not_in_room'],
    [
      {
        waitForRosterPeer: async () => ({
          sessionToken: 'someone-else-token',
          accountUserId: null,
          gateGuestPrincipalId: 'guest-1',
          transportId: 't'
        })
      },
      'invalid_session'
    ],
    [{ credentialProvider: () => null, livekitConfig: () => ({ ...ENABLED, enabled: false }) }, 'livekit_unconfigured'],
    [
      { credentialProvider: () => null, livekitConfig: () => ({ ...ENABLED, gateSecret: 'short' }) },
      'livekit_gate_unconfigured'
    ],
    [{ credentialProvider: () => null }, 'livekit_gate_unavailable']
  ];
  for (const [overrides, reason] of cases) {
    const { service, calls } = setup(overrides);
    assert.deepEqual(await service.admit(request()), { status: 'refused', reason }, reason);
    assert.equal(calls.issued.length, 0, reason);
  }
});

test('identity, principal and moderation state must all be available', async () => {
  const base = setup();
  const store = base.deps.store();
  const cases: Array<[Partial<AdmissionDeps>, RefusalReason]> = [
    [
      {
        store: () => ({
          ...store,
          async getOrCreatePeerIdentity() {
            return { status: 'token_mismatch' };
          }
        })
      },
      'invalid_session'
    ],
    [{ store: () => ({ ...store, normalizeGatePrincipal: () => null }) }, 'livekit_gate_principal_unavailable'],
    [
      {
        store: () => ({
          ...store,
          async isRoomServerMuted() {
            throw new Error('db down');
          }
        })
      },
      'server_mute_unavailable'
    ]
  ];
  for (const [overrides, reason] of cases) {
    const { service } = setup(overrides);
    assert.deepEqual(await service.admit(request()), { status: 'refused', reason }, reason);
  }
  const accounts = setup({ memberships: () => null }, 'user-1');
  assert.deepEqual(await accounts.service.admit(request({ user: { id: 'user-1' } })), {
    status: 'refused',
    reason: 'membership_unavailable'
  });
});

test('a failed issue is refused and logged', async () => {
  const { entries, log } = quietLog();
  const { service } = setup({
    credentialProvider: () => ({ issueAdmission: async () => ({ status: 'unavailable', admission: null }) })
  });
  assert.deepEqual(await service.admit(request({ log })), {
    status: 'refused',
    reason: 'livekit_gate_credential_unavailable'
  });
  assert.equal(entries.warn()[0]?.code, 'livekit_gate_credential_unavailable');
});

test('a server mute that lands during issue revokes and reissues without the microphone', async () => {
  const { service, calls, deps } = setup();
  let lookups = 0;
  const store = deps.store();
  deps.store = () => ({
    ...store,
    async isRoomServerMuted() {
      lookups += 1;
      return lookups > 1;
    }
  });
  const admission = issued(await service.admit(request()));
  assert.deepEqual(calls.revokedCredentials, ['cred-1']);
  assert.equal(calls.issued[1]?.canPublishMicrophone, false);
  assert.equal(admission.gateCredentialId, 'cred-2');
});

test('a reissue after a mute race can still fail', async () => {
  let issues = 0;
  let lookups = 0;
  const { service, deps } = setup({
    credentialProvider: () => ({
      async issueAdmission() {
        issues += 1;
        return issues === 1
          ? {
              status: 'issued',
              admission: { gateCredentialId: 'cred-1', room: 'lk', token: 'jwt', ttlSeconds: 60, url: 'wss://gate' }
            }
          : { status: 'unavailable', admission: null };
      }
    })
  });
  const store = deps.store();
  deps.store = () => ({
    ...store,
    async isRoomServerMuted() {
      lookups += 1;
      return lookups > 1;
    }
  });
  assert.deepEqual(await service.admit(request()), {
    status: 'refused',
    reason: 'livekit_gate_credential_unavailable'
  });
});

test('a failing mute re-check revokes the issued credential and rethrows', async () => {
  let lookups = 0;
  const { service, calls, deps } = setup();
  const store = deps.store();
  deps.store = () => ({
    ...store,
    async isRoomServerMuted() {
      lookups += 1;
      if (lookups > 1) throw new Error('lost');
      return false;
    }
  });
  await assert.rejects(service.admit(request()), /lost/);
  assert.deepEqual(calls.revokedCredentials, ['cred-1']);
});

test('a ban that lands during admission revokes the principal', async () => {
  let checks = 0;
  const { service, calls } = setup({ findRoomBan: async () => (++checks > 1 ? { id: 'ban' } : null) });
  assert.deepEqual(await service.admit(request()), { status: 'refused', reason: 'room_banned' });
  assert.deepEqual(calls.revokedPrincipals, [{ roomId: 'room-1', principal: PRINCIPAL }]);
  const noBoundary = setup({
    findRoomBan: async () => (++checks > 3 ? { id: 'ban' } : null),
    credentialBoundary: () => null
  });
  assert.deepEqual(await noBoundary.service.admit(request()), { status: 'refused', reason: 'room_banned' });
});

test('account admissions persist membership and revoke the credential when that fails', async () => {
  const user = { id: 'user-1', avatarColorKey: 'green' };
  const ok = setup({}, user.id);
  assert.equal((await ok.service.admit(request({ user }))).status, 'issued');
  assert.deepEqual(ok.calls.persisted, [
    { roomId: 'room-1', userId: 'user-1', ip: '203.0.113.1', admissionSucceeded: true }
  ]);

  for (const [status, reason] of [
    ['banned', 'room_banned'],
    ['not_found', 'membership_persist_failed']
  ] as const) {
    const refused = setup(
      {
        memberships: () => ({ service: { persistSuccessfulAdmission: async () => ({ status }) } })
      },
      user.id
    );
    assert.deepEqual(await refused.service.admit(request({ user })), { status: 'refused', reason });
    assert.deepEqual(refused.calls.revokedCredentials, ['cred-1']);
  }

  const thrown = setup(
    {
      memberships: () => ({
        service: {
          persistSuccessfulAdmission: async () => {
            throw new Error('db down');
          }
        }
      })
    },
    user.id
  );
  await assert.rejects(thrown.service.admit(request({ user })), /db down/);
  assert.deepEqual(thrown.calls.revokedCredentials, ['cred-1']);
});

test('credential cleanup failures are metered and never hide the primary failure', async () => {
  const primary = new Error('primary');
  let failures = 0;
  const { entries, log } = quietLog();
  const refuse = fake<CredentialBoundary>({
    async revokeCredential() {
      return { status: 'not_found' };
    }
  });
  await assert.rejects(
    revokeIssuedAdmission({
      boundary: refuse,
      cause: primary,
      credentialId: 'c',
      principal: PRINCIPAL,
      recordFailure: () => {
        failures += 1;
      },
      log,
      roomId: 'r'
    }),
    (error) => {
      assert.ok(error instanceof AggregateError);
      const { errors }: { errors: unknown[] } = error;
      assert.equal(errors[0], primary);
      assert.equal(fieldOf(errors[1], 'code'), 'credential_revoke_cleanup_refused');
      assert.equal(error.cause, primary, 'the cause is the primary failure');
      return true;
    }
  );
  await assert.rejects(
    revokeIssuedAdmission({
      boundary: null,
      credentialId: 'c',
      principal: PRINCIPAL,
      recordFailure: () => {
        failures += 1;
      },
      log: undefined,
      roomId: 'r'
    }),
    /cleanup was refused/
  );
  assert.equal(failures, 2);
  assert.equal(entries.error()[0]?.code, 'credential_revoke_cleanup_failed');
});

test('a server mute revokes the principal and survives a failing revocation', async () => {
  const ok = setup();
  const { log, entries } = quietLog();
  await ok.service.revokeForServerMute({ roomId: 'room-1', peerId: 'peer-1', principal: PRINCIPAL, log });
  assert.equal(ok.calls.revokedPrincipals.length, 1);

  const failing = setup({
    credentialBoundary: () =>
      fake<CredentialBoundary>({
        async revokePrincipal() {
          throw new Error('db down');
        }
      })
  });
  await failing.service.revokeForServerMute({ roomId: 'room-1', peerId: 'peer-1', principal: PRINCIPAL, log });
  assert.equal(failing.calls.failures, 1);
  assert.equal(entries.error()[0]?.evt, 'livekit.mute_failed');

  const none = setup({ credentialBoundary: () => null });
  await none.service.revokeForServerMute({ roomId: 'room-1', peerId: 'peer-1', principal: PRINCIPAL, log });
});

test('LiveKit configuration needs credentials, both URLs and a gate in front of the SFU', () => {
  const env = { LIVEKIT_INTERNAL_URL: 'ws://livekit:7880', LIVEKIT_API_KEY: ' k ', LIVEKIT_API_SECRET: ' s ' };
  const config = readLiveKitConfig(env, { gatePublicUrl: 'wss://gate.example', gateSecret: 'x'.repeat(32) });
  assert.deepEqual(config, {
    adminUrl: 'http://livekit:7880',
    apiKey: 'k',
    apiSecret: 's',
    enabled: true,
    gateSecret: 'x'.repeat(32),
    gateUrl: 'wss://gate.example',
    url: 'ws://livekit:7880'
  });
  assert.equal(
    readLiveKitConfig(
      { LIVEKIT_URL: 'ws://livekit:7880', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's' },
      { gatePublicUrl: '', gateSecret: '' }
    ).enabled,
    false,
    'browsers must not reach the SFU directly'
  );
  assert.equal(readLiveKitConfig({}, { gatePublicUrl: '', gateSecret: '' }).enabled, false);
  assert.equal(liveKitHttpUrl('wss://a'), 'https://a');
  assert.equal(liveKitHttpUrl(''), '');
});

test('LiveKit admin removes participants and treats "already gone" as success', async () => {
  const logger = recordingLogger();
  const removed: string[][] = [];
  let failWith: Error | null = null;
  const client = fake<LiveKitAdminClient>({
    async removeParticipant(room, id) {
      if (failWith) throw failWith;
      removed.push([room, id]);
    }
  });
  const admin = createLiveKitAdmin({
    config: () => ENABLED,
    roomName: (id) => `vr-${id}`,
    logger: () => logger,
    clientFactory: () => client
  });
  await admin.removeParticipant('room-1', 'peer-1');
  assert.deepEqual(removed, [['vr-room-1', 'peer-1']]);
  failWith = Object.assign(new Error('twirp error unknown: participant does not exist'), { status: 404 });
  await admin.removeParticipant('room-1', 'peer-1');
  assert.equal(logger.records.length, 0);
  failWith = new Error('boom');
  await admin.removeParticipant('room-1', 'peer-1');
  assert.equal(logger.records[0]?.evt, 'livekit.participant_remove_failed');

  const disabled = createLiveKitAdmin({
    config: () => ({ ...ENABLED, enabled: false }),
    roomName: String,
    logger: () => recordingLogger(),
    clientFactory: () => {
      throw new Error('must not connect');
    }
  });
  await disabled.removeParticipant('room-1', 'peer-1');
  assert.equal(await disabled.setParticipantMuted('room-1', 'peer-1', true), undefined);
});

test('only RoomService not-found answers confirm that a native voice companion is absent', () => {
  const twirp = (message: string, status = 404, code = 'not_found') => new ServerError('twirp', message, status, code);
  assert.equal(isNativeVoiceParticipantAbsent(twirp('participant does not exist')), true);
  assert.equal(isNativeVoiceParticipantAbsent(twirp('requested room does not exist')), true);
  assert.equal(isNativeVoiceParticipantAbsent(twirp('page not found')), false);
  assert.equal(isNativeVoiceParticipantAbsent(twirp('participant does not exist', 404, 'bad_route')), false);
  assert.equal(isNativeVoiceParticipantAbsent(twirp('participant does not exist', 500)), false);
  assert.equal(
    isNativeVoiceParticipantAbsent(Object.assign(new Error('participant does not exist'), { status: 404 })),
    false
  );
});

test('a native voice companion removal is confirmed, bounded in time and fails closed', async () => {
  const gone = new ServerError('twirp', 'participant does not exist', 404, 'not_found');
  let removeError: Error | null = null;
  let stillThere = false;
  const timeouts: Array<number | undefined> = [];
  const client = fake<LiveKitAdminClient>({
    async removeParticipant() {
      if (removeError) throw removeError;
    },
    async getParticipant() {
      if (stillThere) return { tracks: [] };
      throw gone;
    }
  });

  await removeNativeVoiceParticipant(client, 'vr-room-1', 'peer-1#voice.lease');
  stillThere = true;
  await assert.rejects(removeNativeVoiceParticipant(client, 'vr-room-1', 'peer-1#voice.lease'), /still present/);
  stillThere = false;
  removeError = gone;
  await removeNativeVoiceParticipant(client, 'vr-room-1', 'peer-1#voice.lease');

  const admin = createLiveKitAdmin({
    config: () => ENABLED,
    roomName: (id) => `vr-${id}`,
    logger: recordingLogger,
    clientFactory: (_livekit, requestTimeout) => {
      timeouts.push(requestTimeout);
      return client;
    }
  });
  await admin.removeNativeVoiceParticipant('room-1', 'peer-1#voice.lease');
  removeError = new Error('connection refused');
  await assert.rejects(admin.removeNativeVoiceParticipant('room-1', 'peer-1#voice.lease'), /connection refused/);
  removeError = null;
  stillThere = true;
  await assert.rejects(admin.removeNativeVoiceParticipant('room-1', 'peer-1#voice.lease'), /still present/);
  stillThere = false;
  await admin.removeNativeVoiceParticipant('room-1', 'peer-1#voice.lease');
  assert.deepEqual(timeouts, [
    NATIVE_VOICE_ADMIN_TIMEOUT_SECONDS,
    NATIVE_VOICE_ADMIN_TIMEOUT_SECONDS,
    NATIVE_VOICE_ADMIN_TIMEOUT_SECONDS,
    NATIVE_VOICE_ADMIN_TIMEOUT_SECONDS
  ]);

  const disabled = createLiveKitAdmin({
    config: () => ({ ...ENABLED, enabled: false }),
    roomName: String,
    logger: recordingLogger,
    clientFactory: () => {
      throw new Error('must not connect');
    }
  });
  await assert.rejects(disabled.removeNativeVoiceParticipant('room-1', 'peer-1#voice.lease'), /unavailable/);
});

test('an empty participant lookup cannot confirm native voice retirement', async () => {
  const client = {
    async removeParticipant() {},
    async getParticipant() {
      return undefined;
    }
  };
  await assert.rejects(removeNativeVoiceParticipant(client, 'vr-room-1', 'peer-1#voice.lease'), /unconfirmed/);
});

test('the default LiveKit admin client gives companion removal a short timeout', async () => {
  const admin = createLiveKitAdmin({
    config: () => ({ ...ENABLED, adminUrl: 'http://127.0.0.1:1' }),
    roomName: String,
    logger: recordingLogger
  });
  await assert.rejects(admin.removeNativeVoiceParticipant('room-1', 'peer-1#voice.lease'));
  const logger = recordingLogger();
  const moderated = createLiveKitAdmin({
    config: () => ({ ...ENABLED, adminUrl: 'http://127.0.0.1:1' }),
    roomName: String,
    logger: () => logger
  });
  await moderated.removeParticipant('room-1', 'peer-1');
  assert.equal(logger.records[0]?.evt, 'livekit.participant_remove_failed');
});

test('companion removal uses the admitted SFU and revision after the room assignment changes', async () => {
  const calls: unknown[][] = [];
  const admin = createLiveKitAdmin({
    config: () => ENABLED,
    roomName: (id) => `vr-${id}`,
    logger: recordingLogger,
    resolveTarget: async (roomId, media = { region: 'spb', revision: 5 }) => ({
      ...ENABLED,
      ...media,
      adminUrl: `http://${media.region}:7880`,
      roomName: `vr-${roomId}~${media.revision}`
    }),
    clientFactory: ({ adminUrl }) =>
      fake<LiveKitAdminClient>({
        async removeParticipant(room, identity) {
          calls.push(['remove', adminUrl, room, identity]);
        },
        async getParticipant(room, identity) {
          calls.push(['confirm', adminUrl, room, identity]);
          throw new ServerError('twirp', 'participant does not exist', 404, 'not_found');
        }
      })
  });
  await admin.removeNativeVoiceParticipant('room-1', 'peer-1#voice.lease', { region: 'moscow', revision: 4 });
  assert.deepEqual(calls, [
    ['remove', 'http://moscow:7880', 'vr-room-1~4', 'peer-1#voice.lease'],
    ['confirm', 'http://moscow:7880', 'vr-room-1~4', 'peer-1#voice.lease']
  ]);
});

test('LiveKit admin server mute narrows the grant, mutes the mic and falls back to a disconnect', async () => {
  const calls: unknown[][] = [];
  const participant = {
    permission: { canSubscribe: true, canPublishSources: [2, 3, 4] },
    tracks: [
      { source: 2, muted: false, sid: 'mic' },
      { source: 4, muted: false, sid: 'screen-audio' }
    ]
  };
  let getError: Error | null = null;
  let removeError: Error | null = null;
  const client = fake<LiveKitAdminClient>({
    async getParticipant() {
      if (getError) throw getError;
      return participant;
    },
    async updateParticipant(_room, _id, _metadata, permission) {
      calls.push(['update', permission.canPublishSources]);
    },
    async mutePublishedTrack(_room, _id, sid) {
      calls.push(['mute', sid]);
    },
    async removeParticipant() {
      if (removeError) throw removeError;
      calls.push(['remove']);
    }
  });
  const logger = recordingLogger();
  const admin = createLiveKitAdmin({
    config: () => ENABLED,
    roomName: String,
    logger: () => logger,
    clientFactory: () => client
  });

  assert.deepEqual(await admin.setParticipantMuted('room-1', 'peer-1', true), { status: 'applied' });
  // TrackSource: 2 microphone, 3 screen share, 4 screen share audio.
  assert.deepEqual(calls, [
    ['update', [3, 4]],
    ['mute', 'mic']
  ]);
  calls.length = 0;
  assert.deepEqual(await admin.setParticipantMuted('room-1', 'peer-1', false), { status: 'applied' });
  assert.deepEqual(calls, [['update', [2, 3, 4]]], 'unmuting keeps the declared sources and the microphone');

  getError = Object.assign(new Error('sfu said 404'), { status: 404 });
  assert.deepEqual(await admin.setParticipantMuted('room-1', 'peer-1', true), { status: 'offline' });
  const muteFailure = new Error('sfu down');
  getError = muteFailure;
  calls.length = 0;
  assert.deepEqual(await admin.setParticipantMuted('room-1', 'peer-1', true), { status: 'disconnected' });
  assert.deepEqual(calls, [['remove']]);
  await assert.rejects(admin.setParticipantMuted('room-1', 'peer-1', false), /sfu down/);
  removeError = new Error('remove failed');
  await assert.rejects(admin.setParticipantMuted('room-1', 'peer-1', true), (error) => {
    assert.ok(error instanceof AggregateError);
    const { errors }: { errors: unknown[] } = error;
    assert.equal(errors[0], muteFailure);
    assert.equal(errors[1], removeError);
    assert.equal(error.cause, muteFailure, 'the cause is the mute failure');
    return true;
  });
  assert.equal(logger.records[0]?.evt, 'livekit.mute_failed');
});

test('mute permissions and "already gone" classification', () => {
  // TrackSource: 1 camera, 2 microphone, 3 screen share, 4 screen share audio.
  assert.deepEqual(resolveServerMutePermission(undefined, true).canPublishSources, [1, 3, 4]);
  assert.deepEqual(
    resolveServerMutePermission({ canPublishSources: [] }, false).canPublishSources.sort(),
    [1, 2, 3, 4]
  );
  assert.equal(isLiveKitParticipantAlreadyGone({ code: 'NOT_FOUND' }), true);
  assert.equal(isLiveKitParticipantAlreadyGone(null), false);
  assert.equal(tokensMatch('abc', 'abc'), true);
  assert.equal(tokensMatch('abc', 'abd'), false);
  assert.equal(tokensMatch('', ''), false);
  assert.equal(tokensMatch('abc', 'abcd'), false);
});

test('server mute stays inside the declared grant and the surface ceiling', () => {
  const { CAMERA, MICROPHONE, SCREEN_SHARE, SCREEN_SHARE_AUDIO } = TrackSource;
  // Muting drops only the microphone from what the participant was granted.
  const muted = resolveServerMutePermission({ canPublishSources: [MICROPHONE, CAMERA, SCREEN_SHARE] }, true, 'meet');
  assert.deepEqual(
    [muted.canPublish, muted.canPublishSources, muted.canPublishData],
    [true, [CAMERA, SCREEN_SHARE], false]
  );
  // A participant whose publishing LiveKit already revoked stays revoked on unmute.
  const revoked = resolveServerMutePermission({ canPublish: false, canPublishSources: [CAMERA] }, false, 'meet');
  assert.deepEqual([revoked.canPublish, revoked.canPublishSources], [false, []]);
  // Muting a widget guest who could only speak leaves nothing to publish.
  const silent = resolveServerMutePermission({ canPublishSources: [MICROPHONE] }, true, 'widget');
  assert.deepEqual([silent.canPublish, silent.canPublishSources], [false, []]);
  // A grant without a source list falls back to the surface ceiling.
  const malformed = resolveServerMutePermission({}, true, 'widget');
  assert.deepEqual(malformed.canPublishSources, [CAMERA, SCREEN_SHARE, SCREEN_SHARE_AUDIO]);
});

test('live widget mute and unmute preserve the camera and data denial', async () => {
  const { CAMERA, MICROPHONE } = TrackSource;
  let permission = { canPublishSources: [MICROPHONE, CAMERA], canPublishData: false };
  const client = fake<LiveKitAdminClient>({
    getParticipant: async () => ({ permission }),
    updateParticipant: async (_room, _peer, _metadata, updated) => {
      assert.ok(updated.canPublishSources);
      assert.equal(fieldOf(updated, 'canPublishData'), false);
      permission = { canPublishSources: updated.canPublishSources, canPublishData: false };
    }
  });
  const admin = createLiveKitAdmin({
    config: () => ENABLED,
    roomName: String,
    logger: recordingLogger,
    clientFactory: () => client
  });
  assert.deepEqual(await admin.setParticipantMuted('widget-room', 'peer', true, 'widget'), { status: 'applied' });
  assert.deepEqual(permission.canPublishSources, [CAMERA]);
  assert.deepEqual(await admin.setParticipantMuted('widget-room', 'peer', false, 'widget'), { status: 'applied' });
  assert.deepEqual(permission.canPublishSources, [CAMERA, MICROPHONE]);
});

test('live widget unmute intersects legacy and overbroad grants with the widget ceiling', async () => {
  const { CAMERA, MICROPHONE, SCREEN_SHARE, SCREEN_SHARE_AUDIO } = TrackSource;
  for (const sources of [[], [CAMERA, SCREEN_SHARE, SCREEN_SHARE_AUDIO]]) {
    const updates: unknown[] = [];
    const admin = createLiveKitAdmin({
      config: () => ENABLED,
      roomName: String,
      logger: recordingLogger,
      clientFactory: () =>
        fake<LiveKitAdminClient>({
          getParticipant: async () => ({ permission: { canPublishSources: sources, canPublishData: true } }),
          updateParticipant: async (_room, _peer, _metadata, permission) => {
            updates.push([permission.canPublishSources, fieldOf(permission, 'canPublishData')]);
          }
        })
    });
    const result = await admin.setParticipantMuted('widget-room', 'peer', false, 'widget');
    assert.deepEqual(result, { status: 'applied' });
    assert.deepEqual(updates, [
      [
        sources.length
          ? [CAMERA, SCREEN_SHARE, SCREEN_SHARE_AUDIO, MICROPHONE]
          : [MICROPHONE, CAMERA, SCREEN_SHARE, SCREEN_SHARE_AUDIO],
        false
      ]
    ]);
  }
});

for (const accountUserId of [null, 'user-1']) {
  test(`roster identity ${accountUserId} rejects every inconsistent HTTP identity`, async () => {
    for (const id of [null, 'user-1', 'user-2'].filter((id) => id !== accountUserId)) {
      const { service, calls } = setup({}, accountUserId);
      assert.deepEqual(await service.admit(request({ user: id ? { id } : null })), {
        status: 'refused',
        reason: 'invalid_session'
      });
      assert.equal(calls.issued.length, 0);
      assert.equal(calls.persisted.length, 0);
    }
  });
}

test('guest persisted identity must agree with the roster', async () => {
  const { service, deps, calls } = setup();
  const store = deps.store();
  deps.store = () => ({
    ...store,
    getOrCreatePeerIdentity: async () => ({ status: 'created', identity: { id: 'other' } })
  });
  assert.deepEqual(await service.admit(request()), { status: 'refused', reason: 'invalid_session' });
  assert.equal(calls.issued.length, 0);
});

for (const phase of ['identity', 'issue', 'mute', 'reissue', 'membership'] as const) {
  test(`replacement during ${phase} refuses and revokes only the captured credential`, { timeout: 5000 }, async () => {
    const { service, deps, calls } = setup({}, 'user-1');
    const reached = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const pause = async () => {
      reached.resolve();
      await resume.promise;
    };
    const store = deps.store();
    const provider = deps.credentialProvider();
    assert.ok(provider);
    let muteReads = 0;
    let issues = 0;
    deps.store = () => ({
      ...store,
      async getOrCreatePeerIdentity(input) {
        if (phase === 'identity') await pause();
        return store.getOrCreatePeerIdentity(input);
      },
      async isRoomServerMuted() {
        muteReads++;
        if (phase === 'mute' && muteReads === 2) await pause();
        return phase === 'reissue' && muteReads > 1;
      }
    });
    deps.credentialProvider = () => ({
      async issueAdmission(input) {
        issues++;
        const result = await provider.issueAdmission(input);
        if ((phase === 'issue' && issues === 1) || (phase === 'reissue' && issues === 2)) await pause();
        return result;
      }
    });
    const memberships = deps.memberships();
    assert.ok(memberships);
    deps.memberships = () => ({
      service: {
        async persistSuccessfulAdmission(input) {
          const result = await memberships.service.persistSuccessfulAdmission(input);
          if (phase === 'membership') await pause();
          return result;
        }
      }
    });
    const pending = service.admit(request({ user: { id: 'user-1' } }));
    try {
      await reached.promise;
      const old = deps.currentRosterPeer('room-1', 'peer-1');
      assert.ok(old);
      deps.currentRosterPeer = () => ({ ...old, transportId: 'replacement' });
      resume.resolve();
      assert.deepEqual(await pending, { status: 'refused', reason: 'invalid_session' });
      assert.deepEqual(
        calls.revokedCredentials,
        phase === 'identity' ? [] : phase === 'reissue' ? ['cred-1', 'cred-2'] : ['cred-1']
      );
      assert.equal(calls.persisted.length, phase === 'membership' ? 1 : 0);
    } finally {
      resume.resolve();
    }
  });
}

test('stale issued admission cleanup failure is metered and never returned', async () => {
  const { service, deps, calls } = setup();
  const provider = deps.credentialProvider();
  assert.ok(provider);
  deps.credentialProvider = () => ({
    async issueAdmission(input) {
      const result = await provider.issueAdmission(input);
      deps.currentRosterPeer = () => null;
      return result;
    }
  });
  deps.credentialBoundary = () => ({
    revokeCredential: async () => {
      throw new Error('cleanup unavailable');
    },
    revokePrincipal: async () => {}
  });
  const { log, entries } = quietLog();
  await assert.rejects(service.admit(request({ log })), /cleanup unavailable/);
  assert.equal(calls.failures, 1);
  assert.equal(entries.error()[0]?.code, 'credential_revoke_cleanup_failed');
});

test('widget admission derives its narrow media sources from trusted scope and rejects account identity', async () => {
  const widget = setup({ roomAllowed: async (_id, surface) => surface === 'widget' });
  assert.deepEqual(await widget.service.admit(request()), { status: 'refused', reason: 'room_not_found' });
  assert.equal(widget.calls.issued.length, 0);
  assert.equal((await widget.service.admit(request({ surface: 'widget' }))).status, 'issued');
  assert.equal(widget.calls.issued[0]?.canPublishScreen, true);
  assert.equal(widget.calls.issued[0]?.canPublishMicrophone, true);
  assert.deepEqual(await widget.service.admit(request({ surface: 'widget', user: { id: 'account' } })), {
    status: 'refused',
    reason: 'invalid_session'
  });
  assert.equal(widget.calls.issued.length, 1);
});

test('disabling widget admission while credential issuance is pending revokes the new credential', async () => {
  let checks = 0;
  const widget = setup({ roomAllowed: async () => ++checks === 1 });
  assert.deepEqual(await widget.service.admit(request({ surface: 'widget' })), {
    status: 'refused',
    reason: 'room_not_found'
  });
  assert.equal(widget.calls.issued.length, 1);
  assert.deepEqual(widget.calls.revokedCredentials, ['cred-1']);
});
