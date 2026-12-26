import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import type { Attachment } from '@voiceroom/shared/contracts/messages';
import { useCallActivityStore } from '@/shared/call-activity.store';
import VoiceMessage from '@/shared/chat/VoiceMessage.vue';
import { renderWithApp } from '../helpers/render';

const attachment: Attachment = {
  id: 'voice-1',
  url: '/api/media/attachments/voice-1/file',
  width: null,
  height: null,
  kind: 'file',
  name: 'voice.m4a',
  mimeType: 'audio/mp4',
  bytes: 1000,
  context: 'dm',
  state: 'ready',
  order: 0,
  voice: { durationMs: 14_000, peaks: [10, 50, 90] }
};

let played: HTMLMediaElement[] = [];
let paused: HTMLMediaElement[] = [];

beforeEach(() => {
  played = [];
  paused = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  );
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    played.push(this);
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    paused.push(this);
  });
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
});

const mount = () => renderWithApp(VoiceMessage, { props: { attachment, own: false } });

test('shows the recorded length and loads nothing before playback', async () => {
  const view = await mount();
  expect(screen.getByText('0:14')).toBeTruthy();
  const audio = view.container.querySelector('audio');
  expect(audio?.getAttribute('preload')).toBe('none');
  expect(audio?.getAttribute('src')).toBe(attachment.url);
});

test('plays and pauses, showing the elapsed time', async () => {
  const view = await mount();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Слушать' }));
  expect(played).toHaveLength(1);
  const audio = played[0];
  if (!audio) throw new Error('nothing played');
  Object.defineProperty(audio, 'currentTime', { configurable: true, writable: true, value: 3.4 });
  audio.dispatchEvent(new Event('timeupdate'));
  expect(await screen.findByText('0:03')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Пауза' }));
  expect(paused).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Слушать' })).toBeTruthy();
  view.unmount();
});

test('seeks with the keyboard', async () => {
  const view = await mount();
  const slider = await screen.findByRole('slider', { name: 'Позиция в записи' });
  slider.focus();
  await userEvent.keyboard('{ArrowRight}');
  expect(slider.getAttribute('aria-valuetext')).toBe('0:00 из 0:14');
  expect(view.container.querySelector('audio')?.currentTime).toBeCloseTo(0.7);
});

test('starting a second message stops the first', async () => {
  await mount();
  const { render } = await import('@testing-library/vue');
  render(VoiceMessage, { props: { attachment: { ...attachment, id: 'voice-2' }, own: true } });
  const user = userEvent.setup();
  const [first, second] = screen.getAllByRole('button', { name: 'Слушать' });
  if (!first || !second) throw new Error('two players expected');
  await user.click(first);
  await user.click(second);
  expect(paused).toEqual([played[0]]);
  expect(screen.getAllByRole('button', { name: 'Пауза' })).toHaveLength(1);
});

test('stops when a call starts and when it leaves the screen', async () => {
  const view = await mount();
  await userEvent.click(screen.getByRole('button', { name: 'Слушать' }));
  useCallActivityStore().active = true;
  await vi.waitFor(() => expect(paused).toHaveLength(1));
  await userEvent.click(screen.getByRole('button', { name: 'Слушать' }));
  view.unmount();
  expect(paused).toHaveLength(2);
});

test('a failed load says so and can be tried again', async () => {
  const view = await mount();
  const audio = view.container.querySelector('audio');
  if (!audio) throw new Error('no audio');
  audio.dispatchEvent(new Event('error'));
  expect(await screen.findByRole('alert')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Повторить воспроизведение' }));
  expect(played).toHaveLength(1);
});
