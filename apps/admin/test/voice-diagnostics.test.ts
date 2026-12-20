import { expect, test } from 'vitest';
import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import VoiceDiagnostics from '../src/pages/call/VoiceDiagnostics.vue';
import { renderAsStaff } from './helpers/render.ts';
import { stubApi } from './helpers/api.ts';

const props = { kind: 'feedbackId' as const, id: 'fa563426-0758-4834-84f3-caebdb69940c' };
test('staff without combined access cannot prepare a report', () => {
  const calls = stubApi({});
  renderAsStaff(VoiceDiagnostics, { props }, 'moderator');
  expect(screen.queryByRole('button', { name: 'Подготовить отчёт' })).toBeNull();
  expect(calls).toHaveLength(0);
});
test('requests a preview only after the click and blocks ambiguous feedback', async () => {
  const calls = stubApi({
    'GET /api/admin/voice-diagnostics': { status: 409, body: { ok: false, code: 'invalid_request' } }
  });
  renderAsStaff(VoiceDiagnostics, { props });
  expect(calls).toHaveLength(0);
  await userEvent.click(screen.getByRole('button', { name: 'Подготовить отчёт' }));
  expect(await screen.findByText(/нескольким подключениям/)).toBeTruthy();
  expect(calls[0]?.url.search).toBe('?feedbackId=' + props.id + '&preview=true');
  expect(screen.queryByRole('button', { name: 'Скачать JSON' })).toBeNull();
});
