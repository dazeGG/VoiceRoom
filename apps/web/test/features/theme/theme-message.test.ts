import { expect, test } from 'vitest';
import type { RoomMessageContentV1 } from '@voiceroom/shared/room-message-content';
import { themeMessage } from '@/shared/theme/theme-message';

const code = 'VR-2S32M-CVAZE-30D1W';
const shown = (text: string) => themeMessage(text, null).text;

test.each([
  [`Вот тема ${code} и всё`, 'Вот тема и всё'],
  [`Вот тема: ${code}.`, 'Вот тема:.'],
  [`Вот код моей темы\n${code}`, 'Вот код моей темы'],
  [`${code}\nэто моя`, 'это моя'],
  [`раз\n${code}\nдва`, 'раз\nдва'],
  [`раз ${code}\nдва`, 'раз\nдва'],
  [`тема \`${code}\` тут`, 'тема тут'],
  [`тема (${code}) тут`, 'тема тут']
])('the code leaves %j clean', (text, expected) => {
  const result = themeMessage(text, null);
  expect(result.match?.code).toBe(code);
  expect(result.text).toBe(expected);
  expect(result.codeOnly).toBe(false);
});

test('a message that is only a code has nothing left to show', () => {
  for (const text of [code, `  ${code}\n`, `\`${code}\``, `\`\`\`\n${code}\n\`\`\``]) {
    expect(themeMessage(text, null).codeOnly, text).toBe(true);
    expect(shown(text).trim(), text).toBe('');
  }
});

test('only the first code goes, a typo and an address stay as written', () => {
  expect(shown(`${code} или ${code}`)).toBe(`или ${code}`);
  const typo = 'VR-2S32M-CVAZE-30D1X';
  expect(themeMessage(`вот ${typo}`, null)).toMatchObject({ match: null, text: `вот ${typo}` });
  const link = `https://example.com/?theme=${code}`;
  expect(themeMessage(link, null)).toMatchObject({ text: link, codeOnly: false });
  expect(themeMessage(link, null).match?.code).toBe(code);
});

test('structured content loses the code from its text and keeps its mentions', () => {
  const content: RoomMessageContentV1 = {
    version: 1,
    segments: [
      { type: 'text', text: 'смотри ' },
      { type: 'mention', userId: 'u1', label: 'Марк' },
      { type: 'text', text: ` ${code} сюда` }
    ]
  };
  const result = themeMessage(`смотри Марк ${code} сюда`, content);
  expect(result.content?.segments).toEqual([
    { type: 'text', text: 'смотри ' },
    { type: 'mention', userId: 'u1', label: 'Марк' },
    { type: 'text', text: ' сюда' }
  ]);
  expect(result.text).toBe('смотри Марк сюда');
});

test('a code inside a link label leaves the link whole', () => {
  const content: RoomMessageContentV1 = {
    version: 1,
    segments: [{ type: 'link', href: 'https://example.com/', label: code }]
  };
  const result = themeMessage(code, content);
  expect(result.content).toEqual(content);
  expect(result.codeOnly).toBe(false);
});

// Far longer than a message may be, so that a quadratic walk around the code
// would take minutes and a linear one takes milliseconds.
test.each([
  ['a long word before it', 'a'.repeat(200_000) + ' '],
  ['a long run of code marks', '`'.repeat(200_000) + 'x '],
  ['a long run of spaces', 'a' + ' '.repeat(200_000) + 'b ']
])('cuts the code out of hostile text quickly: %s', (_name, before) => {
  const started = performance.now();
  expect(themeMessage(before + code, null).match?.code).toBe(code);
  expect(performance.now() - started).toBeLessThan(1000);
});

test.each([
  `**${code}**`,
  `__${code}__`,
  `*${code}*`,
  `_${code}_`,
  `~~${code}~~`,
  `||${code}||`,
  `***${code}***`,
  `**(${code})**`,
  `~~~\n${code}\n~~~`,
  `> ${code}`,
  `- ${code}`,
  `* ${code}`,
  `1. ${code}`,
  `> **${code}**`
])('nothing is left around %j', (text) => {
  expect(themeMessage(text, null)).toMatchObject({ match: { code }, codeOnly: true });
  expect(shown(text)).toBe('');
});

test.each([
  [`вот **${code}** тут`, 'вот тут'],
  [`раз\n> ${code}\nдва`, 'раз\nдва'],
  [`список:\n- ${code}`, 'список:']
])('the wrapper goes and the words of %j stay', (text, expected) => {
  expect(shown(text)).toBe(expected);
});

test.each([
  [`> ${code} и ещё`, '> и ещё'],
  [`2 * ${code} * 3`, '2 * * 3'],
  [`~${code}~`, '~ ~'],
  [`|${code}|`, '| |'],
  [`a_${code}_b`, 'a_ _b'],
  [`**${code}`, '**']
])('marks that do not wrap only the code stay in %j', (text, expected) => {
  expect(shown(text)).toBe(expected);
});
