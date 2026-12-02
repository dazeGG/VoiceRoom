import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { stubWindow } from '../helpers/fresh-module';

const MEMORY_SAMPLE_MS = 30 * 60_000;
const startup = {
  appReadyMs: 80,
  mainWindowCreatedMs: 90,
  mainWindowReadyToShowMs: 150,
  appDidFinishLoadMs: 175
};
const memory = { total: { memoryMb: 680.5 }, byType: { Browser: { memoryMb: 200 } } };
const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 204 }));

beforeEach(() => {
  sessionStorage.clear();
  vi.resetModules();
  vi.useFakeTimers();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function reports() {
  return fetchMock.mock.calls.map(([, request]) => request.body);
}

test('startup is sent once when the marks are ready, including across a web reload', async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce({ startup: { ...startup, appDidFinishLoadMs: null } })
    .mockResolvedValue({ startup });
  stubWindow({ voiceRoomDesktopLoad: { read }, voiceRoomDesktop: { platform: 'win32', version: '1.9.0' } });

  const reporter = await import('@/platform/desktop-telemetry');
  await reporter.startDesktopTelemetry(() => false);
  expect(fetchMock).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(reports()).toEqual([JSON.stringify({ platform: 'win32', startup })]);
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/client-desktop-telemetry',
    expect.objectContaining({ method: 'POST', keepalive: true, priority: 'low' })
  );

  await reporter.startDesktopTelemetry(() => false);
  vi.resetModules();
  await (await import('@/platform/desktop-telemetry')).startDesktopTelemetry(() => false);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

test('the startup deadline sends the available marks even when IPC stalls, with null and invalid marks omitted', async () => {
  const stalled = Promise.withResolvers<unknown>();
  const read = vi
    .fn()
    .mockResolvedValueOnce({
      startup: {
        appReadyMs: 0,
        mainWindowCreatedMs: '50',
        mainWindowReadyToShowMs: -50,
        appDidFinishLoadMs: null,
        extraMark: 20
      }
    })
    .mockReturnValue(stalled.promise);
  stubWindow({ voiceRoomDesktopLoad: { read }, voiceRoomDesktop: { platform: 'custom platform' } });
  await (await import('@/platform/desktop-telemetry')).startDesktopTelemetry(() => false);

  await vi.advanceTimersByTimeAsync(9999);
  expect(fetchMock).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(reports()).toEqual([JSON.stringify({ platform: 'unknown', startup: { appReadyMs: 0 } })]);
  expect(vi.getTimerCount()).toBe(0);
  stalled.resolve({ startup });
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchMock).toHaveBeenCalledOnce();
});

test('memory has one half-hour timer and samples both the tray and an active call', async () => {
  const read = vi.fn().mockResolvedValue({ memory });
  stubWindow({ voiceRoomDesktopLoad: { read }, voiceRoomDesktop: { platform: 'darwin' } });
  const visibility = await import('@/platform/app-visibility');
  let active = false;
  await (await import('@/platform/desktop-telemetry')).startDesktopTelemetry(() => active);
  expect(vi.getTimerCount()).toBe(1);

  visibility.setDesktopWindowVisible(false);
  await vi.advanceTimersByTimeAsync(MEMORY_SAMPLE_MS - 1);
  expect(read).toHaveBeenCalledOnce();
  expect(fetchMock).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);

  visibility.setDesktopWindowVisible(true);
  active = true;
  await vi.advanceTimersByTimeAsync(MEMORY_SAMPLE_MS);
  expect(read).toHaveBeenCalledTimes(3);
  const measures = { totalMb: 680.5, byType: { Browser: 200 } };
  expect(reports()).toEqual([
    JSON.stringify({ platform: 'darwin', memory: { ...measures, state: 'hidden', inCall: false } }),
    JSON.stringify({ platform: 'darwin', memory: { ...measures, state: 'visible', inCall: true } })
  ]);
  expect(vi.getTimerCount()).toBe(1);
});

test('a plain browser and an old CPU-only shell schedule no telemetry', async () => {
  const { startDesktopTelemetry } = await import('@/platform/desktop-telemetry');
  await startDesktopTelemetry(() => false);
  expect(vi.getTimerCount()).toBe(0);

  const read = vi.fn().mockResolvedValue({ appCpuMs: 1, systemBusyMs: 2, systemTotalMs: 3 });
  stubWindow({ voiceRoomDesktopLoad: { read } });
  await startDesktopTelemetry(() => false);
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(MEMORY_SAMPLE_MS);
  expect(read).toHaveBeenCalledOnce();
  expect(fetchMock).not.toHaveBeenCalled();
});
