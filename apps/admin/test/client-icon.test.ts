// VoiceRoom R and the Electron app are told apart by the picture alone, not only by the label.

import { cleanup, render, screen } from '@testing-library/vue';
import { afterEach, expect, test } from 'vitest';
import ClientIcon from '../src/pages/rooms/ClientIcon.vue';

afterEach(cleanup);

test('VoiceRoom R has its own icon beside the Electron app', () => {
  render(ClientIcon, { props: { client: 'desktop_app' } });
  render(ClientIcon, { props: { client: 'desktop_rust' } });
  const drawing = (label: string) => screen.getByRole('img', { name: label }).querySelector('svg')?.innerHTML;
  expect(drawing('VoiceRoom R')).toBeTruthy();
  expect(drawing('приложение')).toBeTruthy();
  expect(drawing('VoiceRoom R')).not.toBe(drawing('приложение'));
});
