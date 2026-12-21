// "How was the call?": sending an answer. Staff read them in the admin app.

import { t } from '@/shared/i18n';
import { CallFeedbackBody, CallFeedbackContextBody, CallFeedbackReceipt } from '@voiceroom/shared/contracts/feedback';
import { Done } from '@voiceroom/shared/contracts/http';
import { api } from './client';

export type { CallFeedbackCall, CallFeedbackRating, CallFeedbackTag } from '@voiceroom/shared/contracts/feedback';

export async function submitCallFeedback(body: CallFeedbackBody): Promise<string | undefined> {
  const { feedbackId } = await api.post('/api/feedback/calls', CallFeedbackReceipt, body, {
    bodySchema: CallFeedbackBody,
    fallback: t('Не удалось отправить отзыв')
  });
  return feedbackId;
}

export async function attachCallFeedbackContext(body: CallFeedbackContextBody): Promise<void> {
  await api.post('/api/feedback/calls/context', Done, body, { bodySchema: CallFeedbackContextBody });
}
