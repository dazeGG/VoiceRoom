// Who is invited to the VoiceRoom R beta, what is promised, and how the
// environment says it.

import test from 'node:test';
import assert from 'node:assert/strict';

import { readApiConfig } from '../../../src/app/config.ts';
import { createRInvitationService, type RBetaSettings } from '../../../src/domains/r-beta/r-invitation.service.ts';

const download = { version: '1.0.0', url: 'https://dl.example/r.exe', size: 10 };
const gain = { voiceCpu: 3, streamCpu: null, voiceMemoryMb: 90, streamMemoryMb: null };
const ada = { id: 'u-ada', login: 'ada' };
const bob = { id: 'u-bob', login: 'bob' };
const rUser = { id: 'u-r', login: 'ruser' };

function invitation(
  invites: RBetaSettings['invites'],
  { available = true, database = true }: { available?: boolean; database?: boolean } = {}
) {
  let fetched = 0;
  const invite = createRInvitationService({
    settings: { invites, logins: [' Ada ', 'ruser'], gain },
    release: {
      latest: async () => {
        fetched += 1;
        return available ? download : null;
      }
    },
    usage: () => (database ? { hasUsedR: async (id) => id === rUser.id } : null)
  });
  return { invite, fetched: () => fetched };
}

test('off invites nobody, promises nothing and asks the download server nothing', async () => {
  const { invite, fetched } = invitation('off');
  for (const user of [ada, null])
    assert.deepEqual(await invite(user), {
      ok: true,
      invite: false,
      gain: { voiceCpu: null, streamCpu: null, voiceMemoryMb: null, streamMemoryMb: null },
      download: null
    });
  assert.equal(fetched(), 0);
});

test('listed invites only the listed logins, never a guest or somebody already on R', async () => {
  const { invite } = invitation('listed');
  assert.deepEqual(await invite(ada), { ok: true, invite: true, gain, download });
  assert.equal((await invite(bob)).invite, false);
  assert.equal((await invite(rUser)).invite, false);
  assert.equal((await invite(null)).invite, false);
});

test('all invites every account that has not used R, and guests', async () => {
  const { invite } = invitation('all');
  assert.equal((await invite(bob)).invite, true);
  assert.equal((await invite(null)).invite, true);
  assert.equal((await invite(rUser)).invite, false);
});

test('without a build to offer, or without knowing who used R, nobody signed in is invited', async () => {
  const withoutBuild = await invitation('all', { available: false }).invite(null);
  assert.deepEqual([withoutBuild.invite, withoutBuild.download], [false, null]);
  assert.equal((await invitation('all', { database: false }).invite(bob)).invite, false);
});

test('the environment sets the mode, the logins and only valid numbers', () => {
  const defaults = readApiConfig({});
  assert.deepEqual(defaults.R_BETA, {
    invites: 'off',
    logins: [],
    gain: { voiceCpu: null, streamCpu: null, voiceMemoryMb: null, streamMemoryMb: null }
  });
  assert.equal(defaults.R_RELEASE_URL, 'https://dl.voiceroom.ru/windows/latest.json');
  assert.equal(readApiConfig({ R_BETA_INVITES: 'everyone' }).R_BETA.invites, 'off');

  const set = readApiConfig({
    R_BETA_INVITES: 'listed',
    R_BETA_LOGINS: ' ada, bob ,',
    R_BETA_VOICE_CPU_GAIN: '2.5',
    R_BETA_STREAM_CPU_GAIN: '0.5',
    R_BETA_VOICE_MEMORY_MB: 'about 90',
    R_BETA_STREAM_MEMORY_MB: '180'
  }).R_BETA;
  assert.deepEqual(set, {
    invites: 'listed',
    logins: ['ada', 'bob'],
    gain: { voiceCpu: 2.5, streamCpu: null, voiceMemoryMb: null, streamMemoryMb: 180 }
  });
});
