import { expect, test } from 'vitest';
import { WHATS_NEW_SLIDES } from '@/features/home/model/whats-new';

test('this release does not configure a release story', () => {
  expect(WHATS_NEW_SLIDES).toBeNull();
});
