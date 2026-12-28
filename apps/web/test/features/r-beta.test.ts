// The pure decisions of the closed test of VoiceRoom R: who is invited, what a
// refusal costs, what the application says and what is remembered.

import { afterEach, expect, test, vi } from 'vitest';
import {
  invites,
  letter,
  mayShowCard,
  mayShowWindow,
  NEW_HISTORY,
  refused,
  SILENCE_MS
} from '@/features/r-beta/r-beta';
import { hasApplied, readHistory, readPending, rememberApplied, writePending } from '@/features/r-beta/r-beta-storage';
import { describeComputer, graphicsName } from '@/features/r-beta/r-computer';

const minute = 60_000;

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  Reflect.deleteProperty(navigator, 'userAgentData');
});

test('five minutes of own screen or ten of talk are worth an invitation', () => {
  expect(invites({ durationMs: 5 * minute, shareMs: 5 * minute })).toBe(true);
  expect(invites({ durationMs: 10 * minute, shareMs: 0 })).toBe(true);
  expect(invites({ durationMs: 10 * minute - 1, shareMs: 5 * minute - 1 })).toBe(false);
});

test('the first no leads to the card a month later, the second to nothing', () => {
  expect(mayShowWindow(NEW_HISTORY)).toBe(true);
  const once = refused(NEW_HISTORY, 0);
  expect(mayShowWindow(once)).toBe(false);
  expect(mayShowCard(once, SILENCE_MS - 1)).toBe(false);
  expect(mayShowCard(once, SILENCE_MS)).toBe(true);
  expect(mayShowCard(refused(once, SILENCE_MS), SILENCE_MS * 10)).toBe(false);
});

test('the application is the person’s own message, with only what they gave', () => {
  expect(letter({ uses: ['watch', 'talk'], wish: '  Стрим тормозит  ', computer: 'Windows 11' })).toBe(
    [
      'Хочу в закрытый тест VoiceRoom R.',
      'В VoiceRoom я общаюсь в играх, смотрю кино с друзьями.',
      'Хочется улучшить: Стрим тормозит',
      'Компьютер: Windows 11'
    ].join('\n')
  );
  expect(letter({ uses: ['stream'], wish: ' ', computer: '' })).toBe(
    'Хочу в закрытый тест VoiceRoom R.\nВ VoiceRoom я стримлю игры.'
  );
});

test('memory of an application belongs to the account that sent it', () => {
  rememberApplied('anya');
  expect(hasApplied('anya')).toBe(true);
  expect(hasApplied('boris')).toBe(false);
  rememberApplied('boris');
  expect(hasApplied('anya')).toBe(true);
});

test('what web 1.15 stored breaks nothing', () => {
  localStorage.setItem(
    'voice-room:r-beta',
    JSON.stringify({ refusals: 1, silentUntil: 5, downloaded: false, shown: true })
  );
  localStorage.setItem('voice-room:r-beta:load', '{"voice":[[1,2]],"stream":[]}');
  sessionStorage.setItem('voice-room:r-beta:pending', '{"kind":"stream","durationMs":1,"shareMs":1,"at":10}');
  expect(readHistory()).toMatchObject({ refusals: 1, silentUntil: 5, shown: true });
  expect(readPending(20)).toMatchObject({ at: 10 });
  localStorage.setItem('voice-room:r-beta', '{');
  localStorage.setItem('voice-room:r-beta:applied', '{"a":1}');
  expect(readHistory()).toEqual(NEW_HISTORY);
  expect(hasApplied('anya')).toBe(false);
  writePending({ at: 0 });
  expect(readPending(3 * 60 * minute)).toBeNull();
});

test.each([
  ['ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 (0x00002184) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'NVIDIA GeForce GTX 1660'],
  ['ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)', 'Intel UHD Graphics 630'],
  ['ANGLE (AMD, AMD Radeon RX 6600 (0x000073FF) Direct3D11 vs_5_0 ps_5_0, D3D11-31.0.1)', 'AMD Radeon RX 6600'],
  ['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)', null],
  ['ANGLE (NVIDIA, NVIDIA GeForce GTX 980 Direct3D11 vs_5_0 ps_5_0), or similar', null],
  ['', null]
])('the renderer %s names the card %s', (renderer, name) => {
  expect(graphicsName(renderer)).toBe(name);
});

test('another system’s version is not taken for Windows', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh)');
  Object.defineProperty(navigator, 'userAgentData', {
    configurable: true,
    value: { getHighEntropyValues: async () => ({ platformVersion: '15.0.0' }) }
  });
  expect(await describeComputer()).toBe('');
});

test.each([
  ['15.0.0', 'Windows 11'],
  ['13.0.0', 'Windows 11'],
  ['10.0.0', 'Windows 10'],
  ['0.3.0', '']
])('platform version %s reads as «%s»', async (platformVersion, expected) => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
  Object.defineProperty(navigator, 'userAgentData', {
    configurable: true,
    value: { getHighEntropyValues: async () => ({ platformVersion }) }
  });
  expect(await describeComputer()).toBe(expected);
});
