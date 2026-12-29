// A phone tile clips its content, so a face with a hat is moved down to keep the hat whole.

import { expect, test } from 'vitest';
import MobileCallTile from '@/features/room/components/MobileCallTile.vue';
import { participant } from '../fixtures/participant';
import { renderWithApp } from '../helpers/render';

test.each([
  ['midnight', true],
  [null, false]
] as const)('a phone tile with hat %s moves the face down: %s', async (hat, moved) => {
  const { container } = await renderWithApp(MobileCallTile, {
    props: { participant: participant({ name: 'Макс', hat }) }
  });
  const avatar = container.querySelector('.mobile-call-tile__avatar');
  expect(avatar?.classList.contains('mobile-call-tile__avatar--hat')).toBe(moved);
});
