// The release story shipped with this web version: the New Year entry.

import { expect, test } from 'vitest';
import { WHATS_NEW_SLIDES, shouldShowWhatsNew } from '@/features/home/model/whats-new';
import { WHATS_NEW_RELEASE } from '@/shared/whats-new-release';

test('the story is the New Year entry: a still picture of the hats and a button to the hat section', () => {
  const [slide] = WHATS_NEW_SLIDES;
  expect(WHATS_NEW_SLIDES).toHaveLength(1);
  expect(slide.video).toBeUndefined();
  expect(slide.poster).toMatch(/\.webp$/);
  expect(slide.action).toBe('hats');
  expect(slide.title).not.toBe('');
});

test('an account that saw the previous release is shown the New Year entry once', () => {
  expect(shouldShowWhatsNew({ lastSeen: 'web/1.6.0' })).toBe(true);
  expect(shouldShowWhatsNew({ lastSeen: WHATS_NEW_RELEASE })).toBe(false);
});
