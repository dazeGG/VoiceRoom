import { afterEach, expect, test, vi } from 'vitest';
import { DESKTOP_ACTIVATION_RETRY_STATUS } from '@voiceroom/shared/contracts/desktop-telemetry';
import { startDesktopActivation, stopDesktopActivation } from '@/platform/desktop-activation';

const installationId = 'c3333333-3333-4333-8333-333333333333';

afterEach(() => {
  stopDesktopActivation();
  vi.useRealTimers();
  delete window.voiceRoomDesktopStatistics;
});

test('Desktop activation retries the same installation after a delayed first launch', async () => {
  vi.useFakeTimers();
  const completeActivation = vi.fn(async () => {});
  window.voiceRoomDesktopStatistics = {
    pendingActivation: async () => installationId,
    completeActivation
  };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: DESKTOP_ACTIVATION_RETRY_STATUS }))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetch);

  startDesktopActivation();
  await vi.advanceTimersByTimeAsync(999);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(completeActivation).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledTimes(2);
  for (const call of [1, 2]) {
    expect(fetch).toHaveBeenNthCalledWith(
      call,
      '/api/metrics/desktop/activation',
      expect.objectContaining({ body: JSON.stringify({ installationId }), credentials: 'same-origin', priority: 'low' })
    );
  }
  expect(completeActivation).toHaveBeenCalledExactlyOnceWith(installationId);
});

test.each(['opt out', 'sign out'])('Desktop activation drops a pending send on %s', async (action) => {
  vi.useFakeTimers();
  const pendingActivation = vi.fn(async (): Promise<string | null> => installationId);
  const completeActivation = vi.fn(async () => {});
  window.voiceRoomDesktopStatistics = { pendingActivation, completeActivation };
  const fetch = vi.fn(async () => new Response(null, { status: DESKTOP_ACTIVATION_RETRY_STATUS }));
  vi.stubGlobal('fetch', fetch);
  startDesktopActivation();
  await vi.advanceTimersByTimeAsync(0);
  if (action === 'opt out') pendingActivation.mockResolvedValue(null);
  else stopDesktopActivation();
  await vi.advanceTimersByTimeAsync(1000);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(completeActivation).not.toHaveBeenCalled();
});
