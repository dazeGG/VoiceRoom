// Who is told about a support message or a call feedback answer, and what the
// alert says: only named staff who may read the subject, never the writer
// themselves, and one failed delivery does not stop the others.

import assert from 'node:assert/strict';
import test from 'node:test';
import type { StaffPermission } from '@voiceroom/shared/contracts/staff';
import { createStaffAlertsService } from '../../../src/domains/support/staff-alerts.service.ts';

const ALICE = { id: 'alice-id', login: 'alice', displayName: 'Алиса' };

function harness(roles: Record<string, StaffPermission[]>, failing = '') {
  const sent = new Array<{ recipientId: string; body: string }>();
  const failures = new Array<unknown>();
  const alerts = createStaffAlertsService({
    recipientIds: [...Object.keys(roles), ...Object.keys(roles)],
    staff: { can: async (userId, permission) => roles[userId]?.includes(permission) ?? false },
    notifyAsOfficial: async (input) => {
      if (input.recipientId === failing) throw new Error('down');
      sent.push(input);
      return { status: 'sent' };
    },
    adminOrigin: 'https://admin.example',
    reportFailure: (error) => failures.push(error)
  });
  return { alerts, sent, failures };
}

test('a support message is announced once to each named account that may answer it', async () => {
  const { alerts, sent } = harness({ root: ['support.reply'], analyst: ['stats.view'], 'alice-id': ['support.reply'] });
  await alerts.supportMessage(ALICE);
  assert.deepEqual(sent, [
    { recipientId: 'root', body: 'Новое сообщение в поддержку от Алиса (@alice)\nhttps://admin.example/support' }
  ]);
});

test('a feedback answer is announced with its rating, tags and comment to those who see the numbers', async () => {
  const { alerts, sent } = harness({ root: ['stats.view'], moderator: ['support.reply'] });
  await alerts.callFeedback({ rating: 'bad', tags: ['delay', 'drops'], comment: 'всё лагало' });
  await alerts.callFeedback({ rating: 'good', tags: [], comment: '' });
  assert.deepEqual(sent, [
    {
      recipientId: 'root',
      body: 'Новый отзыв о звонке: 👎\nЗадержка, Обрывы и переподключения\n«всё лагало»\nhttps://admin.example/quality/feedback'
    },
    { recipientId: 'root', body: 'Новый отзыв о звонке: 👍\nhttps://admin.example/quality/feedback' }
  ]);
});

test('a failed delivery is reported and the other accounts are still told', async () => {
  const { alerts, sent, failures } = harness({ gone: ['support.reply'], root: ['support.reply'] }, 'gone');
  await alerts.supportMessage(ALICE);
  assert.deepEqual(
    sent.map(({ recipientId }) => recipientId),
    ['root']
  );
  assert.equal(failures.length, 1);
});

test('a person without a display name is announced by login', async () => {
  const { alerts, sent } = harness({ root: ['support.reply'] });
  await alerts.supportMessage({ ...ALICE, displayName: '' });
  assert.equal(sent[0]?.body, 'Новое сообщение в поддержку от @alice\nhttps://admin.example/support');
});
