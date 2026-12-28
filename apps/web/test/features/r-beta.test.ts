import { afterEach, expect, test, vi } from 'vitest';
import type { RBetaInvitation } from '@voiceroom/shared/contracts/r-beta';
import {
  compare,
  downloadUrl,
  forecast,
  hasWindowFor,
  invitationKind,
  isWindows,
  mayShowCard,
  mayShowWindow,
  NEW_HISTORY,
  refused,
  SILENCE_MS,
  wholeTimes,
  type ModeLoad
} from '@/features/r-beta/r-beta';
import { createLoadSampler, KEPT_MINUTES, median, readModeLoads, recordMinute } from '@/features/r-beta/r-beta-load';
import { readHistory, readPending, writeHistory, writePending } from '@/features/r-beta/r-beta-storage';
import { tagline, timesLess } from '@/features/r-beta/r-beta-copy';

const minute = 60_000;
const gain: RBetaInvitation['gain'] = { voiceCpu: 2.4, streamCpu: 4.5, voiceMemoryMb: 170, streamMemoryMb: 340 };
const invitation: RBetaInvitation = {
  ok: true,
  invite: true,
  gain,
  download: { version: '0.2.0', url: 'https://dl.voiceroom.ru/r/VoiceRoomR.exe', size: 1 }
};
const load = (minutes: number, cpu: number | null = 10, memoryMb: number | null = 600): ModeLoad => ({
  minutes,
  cpu,
  memoryMb
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
});

test('a share of five minutes or, in the app, a call of ten earns an invitation', () => {
  expect(invitationKind({ durationMs: 6 * minute, shareMs: 5 * minute }, true)).toBe('stream');
  expect(invitationKind({ durationMs: 6 * minute, shareMs: 5 * minute }, false)).toBe('web');
  expect(invitationKind({ durationMs: 10 * minute, shareMs: 5 * minute - 1 }, true)).toBe('voice');
  expect(invitationKind({ durationMs: 10 * minute - 1, shareMs: 0 }, true)).toBeNull();
  expect(invitationKind({ durationMs: 60 * minute, shareMs: 0 }, false)).toBeNull();
  expect(isWindows('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe(true);
  expect(isWindows('Mozilla/5.0 (Macintosh; Intel Mac OS X 14)')).toBe(false);
});

test('the first no silences for a month and leaves only the card; the second ends it', () => {
  const now = 1_000_000;
  expect(mayShowWindow(NEW_HISTORY)).toBe(true);
  expect(mayShowCard(NEW_HISTORY, now)).toBe(false);
  const once = refused(NEW_HISTORY, now);
  expect(mayShowWindow(once)).toBe(false);
  expect(mayShowCard(once, now + SILENCE_MS - 1)).toBe(false);
  expect(mayShowCard(once, now + SILENCE_MS)).toBe(true);
  const twice = refused(once, now + SILENCE_MS);
  expect(mayShowCard(twice, now + 100 * SILENCE_MS)).toBe(false);
  expect(mayShowWindow({ ...NEW_HISTORY, downloaded: true })).toBe(false);
});

test('only an installer from our download server is offered, and only when invited', () => {
  expect(downloadUrl(invitation)).toBe(invitation.download?.url);
  expect(downloadUrl({ ...invitation, invite: false })).toBeNull();
  expect(downloadUrl({ ...invitation, download: null })).toBeNull();
  expect(
    downloadUrl({ ...invitation, download: { version: '0.2.0', url: 'https://example.com/r.exe', size: 1 } })
  ).toBeNull();
});

test('claims round down, take the right Russian form and are absent without a number', () => {
  expect(wholeTimes(4.5)).toBe(4);
  expect(wholeTimes(1.9)).toBeNull();
  expect(wholeTimes(null)).toBeNull();
  expect(tagline('stream', 4)).toBe('Стримы в 4 раза легче для процессора');
  expect(tagline('voice', 5)).toBe('Звонки в 5 раз легче для процессора');
  expect([1.5, 2, 5, 11, 21, 22].map(timesLess)).toEqual([
    'В 1,5 раза',
    'В 2 раза',
    'В 5 раз',
    'В 11 раз',
    'В 21 раз',
    'В 22 раза'
  ]);
  expect(hasWindowFor('voice', gain)).toBe(true);
  expect(hasWindowFor('voice', { ...gain, voiceMemoryMb: null })).toBe(false);
  expect(hasWindowFor('voice', { ...gain, voiceCpu: null })).toBe(false);
  expect(hasWindowFor('stream', { ...gain, streamCpu: null })).toBe(true);
});

test('a forecast is the own median divided by the gain, and only when it is better', () => {
  expect(forecast('stream', load(20, 17.5, 843), gain)).toEqual({
    cpu: 17.5,
    cpuAfter: 3.9,
    memoryMb: 840,
    memoryAfterMb: 340,
    times: 4,
    savedMb: 500
  });
  expect(forecast('stream', load(19), gain)).toBeNull();
  expect(forecast('voice', load(59), gain)).toBeNull();
  expect(forecast('voice', load(60, 4, 160), gain)).toBeNull();
  expect(forecast('voice', load(60), { ...gain, voiceCpu: 1 })).toBeNull();
  expect(forecast('voice', load(60), { ...gain, voiceCpu: null })).toBeNull();
});

test('the comparison is ready, still collecting, or not offered at all', () => {
  const nothing = load(0, null, null);
  expect(compare({ voice: load(60), stream: nothing }, gain).state).toBe('ready');
  expect(compare({ voice: load(25), stream: nothing }, gain)).toEqual({
    state: 'collecting',
    modes: ['voice', 'stream']
  });
  expect(compare({ voice: load(60, 5, 100), stream: nothing }, gain)).toEqual({ state: 'none' });
  expect(
    compare(
      { voice: nothing, stream: nothing },
      { voiceCpu: null, streamCpu: null, voiceMemoryMb: null, streamMemoryMb: null }
    )
  ).toEqual({ state: 'none' });
});

test('the own load is kept as the newest ten hours and read as medians', () => {
  expect(median([])).toBeNull();
  expect(median([9, 1, 5])).toBe(5);
  expect(median([1, 3, 5, 100])).toBe(4);
  for (let index = 0; index < KEPT_MINUTES + 5; index += 1) recordMinute('voice', index < 5 ? 90 : 4, 600);
  expect(readModeLoads().voice).toEqual({ minutes: KEPT_MINUTES, cpu: 4, memoryMb: 600 });
  expect(readModeLoads().stream.minutes).toBe(0);
});

test('damaged or closed storage never breaks and never forgets a refusal on this page', () => {
  localStorage.setItem('voice-room:r-beta', '{');
  localStorage.setItem('voice-room:r-beta:load', '{"voice":[["a",1]],"stream":[]}');
  expect(readHistory()).toEqual(NEW_HISTORY);
  expect(readModeLoads().voice.minutes).toBe(0);

  const closed = () => {
    throw new DOMException('denied', 'SecurityError');
  };
  vi.stubGlobal('localStorage', { getItem: closed, setItem: closed, removeItem: closed, clear: () => {} });
  vi.stubGlobal('sessionStorage', { getItem: closed, setItem: closed, removeItem: closed, clear: () => {} });
  expect(readHistory()).toEqual(NEW_HISTORY);
  writeHistory(refused(NEW_HISTORY, 1));
  expect(readHistory().refusals).toBe(1);
  recordMinute('voice', 4, 600);
  writePending({ kind: 'voice', durationMs: 1, shareMs: 0, at: 1 });
  expect(readPending(1)).toBeNull();
});

test('a left invitation waits two hours and no longer', () => {
  writePending({ kind: 'web', durationMs: 1, shareMs: 1, at: 0 });
  expect(readPending(120 * minute)?.kind).toBe('web');
  expect(readPending(120 * minute + 1)).toBeNull();
});

test('each minute of a call is the difference of two readings; a slept minute is skipped', async () => {
  vi.useFakeTimers();
  let readings = 0;
  const sampler = createLoadSampler(async () => {
    readings += 1;
    const total = { memoryMb: 1500, ...(readings < 4 && { privateMemoryMb: 500 }) };
    return { appCpuMs: readings * 3_000, systemTotalMs: readings * 60_000, memory: { total } };
  });
  sampler.start('stream');
  await vi.advanceTimersByTimeAsync(2 * minute);
  expect(readModeLoads().stream).toEqual({ minutes: 2, cpu: 5, memoryMb: 500 });

  await vi.advanceTimersByTimeAsync(minute);
  // A reading without private memory keeps its processor and no inflated total.
  expect(readModeLoads().stream).toEqual({ minutes: 3, cpu: 5, memoryMb: 500 });

  vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 60 * minute);
  await vi.advanceTimersByTimeAsync(minute);
  expect(readModeLoads().stream.minutes).toBe(3);
  vi.restoreAllMocks();

  sampler.stop();
  await vi.advanceTimersByTimeAsync(5 * minute);
  expect(readModeLoads().stream.minutes).toBe(3);
});
