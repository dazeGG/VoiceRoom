import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { WHATS_NEW_SLIDES } from '@/features/home/model/whats-new';

test('the story starts with the themes and every slide has its clip and poster', () => {
  const slides = WHATS_NEW_SLIDES ?? [];
  expect(slides[0]).toMatchObject({ title: 'Свои темы', action: 'themes' });
  const files = slides.flatMap(({ video, poster }) => [video, poster]);
  expect(files.filter((file) => !file || !existsSync(join(import.meta.dirname, '../../public', file)))).toEqual([]);
});
