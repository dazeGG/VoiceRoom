// Tells chosen staff at once that something came in: a person wrote to
// support, or answered «Как прошёл звонок?». The alert is an ordinary direct
// message from the official account, so it arrives with the usual notification
// and push. It links to the admin app and never names a feedback author or
// quotes a support message: a copy in someone's chat would outlive the
// original being deleted or forgotten.

import type { CallFeedbackRating, CallFeedbackTag } from '@voiceroom/shared/contracts/feedback';
import type { StaffPermission } from '@voiceroom/shared/contracts/staff';
import { CALL_FEEDBACK_TAG_LABELS } from '@voiceroom/shared/feedback-labels';
import type { DirectMessagesService } from '../messaging/direct-messages.service.ts';
import type { StaffCheck } from '../staff/staff-check.ts';

export interface StaffAlertsDeps {
  /** STAFF_ALERT_USER_IDS: who is told. Each still needs the permission to read what the alert is about. */
  recipientIds: readonly string[];
  staff: StaffCheck;
  notifyAsOfficial: DirectMessagesService['notifyAsOfficial'];
  /** The admin app's origin, for the links. */
  adminOrigin: string;
  reportFailure(error: unknown): void;
}

export interface FeedbackAlert {
  rating: CallFeedbackRating;
  tags: readonly CallFeedbackTag[];
  comment: string;
}

export function createStaffAlertsService(deps: StaffAlertsDeps) {
  // An alert never fails or delays what it is about; one recipient's failure does not stop the others.
  async function send(permission: StaffPermission, body: string, exceptUserId: string | null): Promise<void> {
    await Promise.all(
      [...new Set(deps.recipientIds)]
        .filter((recipientId) => recipientId !== exceptUserId)
        .map(async (recipientId) => {
          try {
            if (await deps.staff.can(recipientId, permission)) await deps.notifyAsOfficial({ recipientId, body });
          } catch (error) {
            deps.reportFailure(error);
          }
        })
    );
  }

  /** A person's message to VoiceRoom was stored. Staff who write to it themselves are not told about it. */
  function supportMessage(sender: { id: string; login: string; displayName: string }): Promise<void> {
    const name = sender.displayName ? `${sender.displayName} (@${sender.login})` : `@${sender.login}`;
    return send('support.reply', `Новое сообщение в поддержку от ${name}\n${deps.adminOrigin}/support`, sender.id);
  }

  function callFeedback({ rating, tags, comment }: FeedbackAlert): Promise<void> {
    const lines = [
      rating === 'good' ? 'Новый отзыв о звонке: 👍' : 'Новый отзыв о звонке: 👎',
      tags.map((tag) => CALL_FEEDBACK_TAG_LABELS[tag]).join(', '),
      comment && `«${comment}»`,
      `${deps.adminOrigin}/quality/feedback`
    ];
    return send('stats.view', lines.filter(Boolean).join('\n'), null);
  }

  return Object.freeze({ supportMessage, callFeedback });
}
