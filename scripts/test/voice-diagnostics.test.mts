import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchDiagnostics } from '../voice-diagnostics.mts';

const id = 'da4a52dc-aa1e-4d35-9da2-3cfaafe22925';
test('the CLI pins the host, sends the staff session only there and checks the response', async () => {
  let calls = 0;
  const request: typeof fetch = async (url, init) => {
    calls++;
    assert.equal(
      url instanceof Request ? url.url : url.toString(),
      'https://admin.dev.voiceroom.ru/api/admin/voice-diagnostics?feedbackId=' + id + '&preview=true'
    );
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('Cookie'), '__Host-vr_staff=test');
    return Response.json({ ok: true, name: 'must not emit' });
  };
  await assert.rejects(
    fetchDiagnostics(['https://example.com', 'feedback', id, 'preview'], 'test', request),
    /Expected/
  );
  await assert.rejects(fetchDiagnostics(['dev', 'call', 'bad', 'download'], 'test', request), /Expected/);
  await assert.rejects(fetchDiagnostics(['dev', 'feedback', id, 'preview'], 'test', request), /Unexpected report/);
  assert.equal(calls, 1);
});
