import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import type { Attachment } from '@voiceroom/shared/contracts/messages';
import { OFFICIAL_ACCOUNT_ID } from '@voiceroom/shared/official-account';
import { useCallActivityStore } from '@/shared/call-activity.store';
import { useLocaleStore } from '@/shared/i18n';
import { createVoiceThread, VOICE_THREAD } from '@/shared/chat/voice-thread';
import VoiceMessage from '@/shared/chat/VoiceMessage.vue';
import { stubFetch } from '../fixtures/fetch';
import { renderWithApp } from '../helpers/render';
import { accentBars, heard, stubPlayback, voiceAttachment } from '../helpers/voice';

const attachment = voiceAttachment('voice-1');

let played: HTMLMediaElement[] = [];
let paused: HTMLMediaElement[] = [];

beforeEach(() => {
  ({ played, paused } = stubPlayback());
});

const mount = (props: { attachment?: Attachment; own?: boolean; phone?: boolean } = {}) =>
  renderWithApp(VoiceMessage, { props: { attachment, own: false, messageId: 'm1', ...props } });

/** The message inside a direct thread with `peer-1`, which the server mark needs. */
function mountInThread(props: { attachment: Attachment; own: boolean }, peerId = 'peer-1') {
  const thread = createVoiceThread(peerId, () => []);
  return renderWithApp(VoiceMessage, {
    props: { messageId: 'm1', ...props },
    global: { provide: { [VOICE_THREAD]: thread } }
  });
}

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
  heard(audio, 3.4);
  expect(await screen.findByText('0:03 / 0:14')).toBeTruthy();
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
  render(VoiceMessage, { props: { attachment: voiceAttachment('voice-2'), own: true, messageId: 'm2' } });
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

test('the whole waveform is accent until playback starts, then the listened part, none after a failure', async () => {
  const view = await mount();
  expect(accentBars(view.container)).toBe(3);
  await userEvent.click(screen.getByRole('button', { name: 'Слушать' }));
  heard(played[0], 4.7);
  await vi.waitFor(() => expect(accentBars(view.container)).toBe(1));
  await userEvent.click(screen.getByRole('button', { name: 'Пауза' }));
  expect(accentBars(view.container)).toBe(1);
  played[0]?.dispatchEvent(new Event('ended'));
  await vi.waitFor(() => expect(accentBars(view.container)).toBe(3));
  expect(screen.getByText('0:14')).toBeTruthy();
  played[0]?.dispatchEvent(new Event('error'));
  await vi.waitFor(() => expect(accentBars(view.container)).toBe(0));
});

test('an incoming message loses its dot on a real start and tells the server once', async () => {
  const api = stubFetch({ 'POST /api/dm/peer-1/voice/voice-1/listened': { body: { ok: true } } });
  await mountInThread({ attachment: voiceAttachment('voice-1', { voiceListened: false }), own: false });
  await userEvent.click(screen.getByRole('button', { name: 'Слушать' }));
  // Asked to play is not playing yet.
  expect(screen.getByRole('img', { name: 'Не прослушано' })).toBeTruthy();
  expect(api.calls).toHaveLength(0);
  heard(played[0]);
  await vi.waitFor(() => expect(screen.queryByRole('img')).toBeNull());
  await userEvent.click(screen.getByRole('button', { name: 'Пауза' }));
  await userEvent.click(screen.getByRole('button', { name: 'Слушать' }));
  heard(played[1]);
  expect(api.calls).toHaveLength(1);
});

test('a refused mark keeps playing and is tried again on the next play', async () => {
  let status = 500;
  const api = stubFetch({
    'POST /api/dm/peer-1/voice/voice-1/listened': () => ({
      status,
      body: status === 200 ? { ok: true } : { ok: false, error: 'x', code: 'unavailable' }
    })
  });
  await mountInThread({ attachment: voiceAttachment('voice-1', { voiceListened: false }), own: false });
  await userEvent.click(screen.getByRole('button', { name: 'Слушать' }));
  heard(played[0]);
  await vi.waitFor(() => expect(api.calls).toHaveLength(1));
  expect(screen.getByRole('button', { name: 'Пауза' })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  status = 200;
  await userEvent.click(screen.getByRole('button', { name: 'Пауза' }));
  await userEvent.click(screen.getByRole('button', { name: 'Слушать' }));
  heard(played[1]);
  await vi.waitFor(() => expect(api.calls).toHaveLength(2));
});

test('playing your own message keeps its dot and calls nothing', async () => {
  const api = stubFetch({});
  await mountInThread({ attachment: voiceAttachment('voice-1', { voiceListened: false }), own: true });
  await userEvent.click(screen.getByRole('button', { name: 'Слушать' }));
  heard(played[0]);
  expect(screen.getByRole('img', { name: 'Собеседник ещё не прослушал' })).toBeTruthy();
  expect(api.calls).toHaveLength(0);
});

test('a message without the mark has no dot and calls nothing', async () => {
  const api = stubFetch({});
  await mountInThread({ attachment, own: false });
  expect(screen.queryByRole('img')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Слушать' }));
  heard(played[0]);
  expect(api.calls).toHaveLength(0);
});

test('the speed shows once started, is shared by all messages and keeps the pitch', async () => {
  const view = await mount();
  const { render } = await import('@testing-library/vue');
  render(VoiceMessage, { props: { attachment: voiceAttachment('voice-2'), own: true, messageId: 'm2' } });
  const user = userEvent.setup();
  expect(screen.queryByRole('button', { name: /Скорость/ })).toBeNull();
  const [first, second] = screen.getAllByRole('button', { name: 'Слушать' });
  if (!first || !second) throw new Error('two players expected');
  await user.click(first);
  await user.click(screen.getByRole('button', { name: 'Скорость 1×' }));
  expect(screen.getByRole('button', { name: 'Скорость 1,5×' }).textContent?.trim()).toBe('1,5×');
  const audio = view.container.querySelector('audio');
  expect(audio?.playbackRate).toBe(1.5);
  expect(audio?.preservesPitch).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Скорость 1,5×' }));
  expect(audio?.playbackRate).toBe(2);
  await user.click(second);
  expect(played[1]?.playbackRate).toBe(2);
  const speeds = screen.getAllByRole('button', { name: 'Скорость 2×' });
  const last = speeds.at(-1);
  if (!last) throw new Error('no speed button');
  await user.click(last);
  expect(played[1]?.playbackRate).toBe(1);
});

test('the speed uses the decimal separator of the language', async () => {
  await mount();
  await useLocaleStore().select('en');
  await userEvent.click(await screen.findByRole('button', { name: 'Play' }));
  await userEvent.click(screen.getByRole('button', { name: 'Speed 1×' }));
  expect(screen.getByRole('button', { name: 'Speed 1.5×' })).toBeTruthy();
});

test('a start the browser refuses leaves the message ready, without an error', async () => {
  const view = await mount();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(new DOMException('no gesture', 'NotAllowedError'));
  await userEvent.click(screen.getByRole('button', { name: 'Слушать' }));
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Слушать' })).toBeTruthy());
  expect(screen.queryByRole('alert')).toBeNull();
  expect(accentBars(view.container)).toBe(3);
});

test('a message to support has no dot, as nobody there can take it away', async () => {
  await mountInThread(
    { attachment: voiceAttachment('voice-9', { voiceListened: false }), own: true },
    OFFICIAL_ACCOUNT_ID
  );
  expect(screen.queryByRole('img', { name: 'Собеседник ещё не прослушал' })).toBeNull();
  expect(screen.queryByLabelText('Собеседник ещё не прослушал')).toBeNull();
});

test('the neutral button stands out from a phone bubble', async () => {
  await mount({ phone: true });
  expect(screen.getByRole('button', { name: 'Слушать' }).classList).toContain('ui-icon-button--outline');
});
