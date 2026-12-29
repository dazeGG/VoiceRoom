import assert from 'node:assert/strict';
import test from 'node:test';
import { readApiConfig } from '../../../src/app/config.ts';
import { createRInvitationService } from '../../../src/domains/r-beta/r-invitation.service.ts';

test('closed access and invitations require explicit configuration', () => {
  for (const env of [{}, { R_ACCESS: 'closed', R_BETA_INVITES: 'all' }, { R_BETA_INVITES: 'listed' }]) {
    const config = readApiConfig(env);
    assert.equal(config.R_ACCESS, 'open');
    assert.equal(config.R_BETA_INVITES, 'off');
  }
  const config = readApiConfig({ R_ACCESS: 'testers', R_BETA_INVITES: 'on' });
  assert.equal(config.R_ACCESS, 'testers');
  assert.equal(config.R_BETA_INVITES, 'on');
});

test('open access, disabled invitations, guests and a missing database all keep the prompt closed', async () => {
  const eligibility = () => {
    throw new Error('Eligibility should never be queried');
  };
  assert.equal((await createRInvitationService({ access: 'open', invites: 'on', eligibility })('a')).apply, false);
  assert.equal((await createRInvitationService({ access: 'testers', invites: 'off', eligibility })('a')).apply, false);
  assert.equal((await createRInvitationService({ access: 'testers', invites: 'on', eligibility })(null)).apply, false);
  assert.equal(
    (await createRInvitationService({ access: 'testers', invites: 'on', eligibility: () => null })('a')).apply,
    false
  );
});
