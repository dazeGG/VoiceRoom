import { expect, test } from 'vitest';
import { docsUrl } from '@/shared/docs-url';

test('the dev app links to the dev docs and every other host to the public docs', () => {
  expect(docsUrl('/account/support/', 'app.dev.voiceroom.ru')).toBe('https://docs.dev.voiceroom.ru/account/support/');
  expect(docsUrl('/account/support/', 'voiceroom.ru')).toBe('https://docs.voiceroom.ru/account/support/');
  expect(docsUrl('/widgets/install', 'calls.example.org')).toBe('https://docs.voiceroom.ru/widgets/install');
  expect(docsUrl('/widgets/install', 'notdev.voiceroom.ru')).toBe('https://docs.voiceroom.ru/widgets/install');
});
