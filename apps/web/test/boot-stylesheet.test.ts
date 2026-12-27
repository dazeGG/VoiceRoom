// The entry mounts only after the stylesheet import settles. A rejected
// import has to take the same full-page failure as a route that never loaded,
// not an unstyled shell. The route result is forced false so only the
// stylesheet can produce that screen.

import { screen } from '@testing-library/vue';
import { expect, test, vi } from 'vitest';

vi.mock('../src/router.ts', async (importOriginal) => {
  const original: unknown = await importOriginal();
  if (typeof original !== 'object' || original === null) throw new Error('router module did not load');
  return { ...original, initialRouteFailed: () => Promise.resolve(false) };
});

vi.mock('../src/styles/main.scss', () => {
  throw new Error('stylesheet failed');
});

test('a failed stylesheet shows the page-load failure instead of mounting the shell', async () => {
  localStorage.setItem('voiceroom.locale', 'ru');
  document.body.innerHTML = '<div id="app"></div>';
  await import('../src/main.ts');
  expect(await screen.findByRole('heading', { name: 'Не удалось загрузить VoiceRoom' })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'VoiceRoom запускается' })).toBeNull();
});
