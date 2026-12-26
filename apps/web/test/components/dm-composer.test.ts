import { screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { provideLobby } from '@/features/home/model/lobby-context';
import { useLobbyStore } from '@/features/home/model/lobby.store';
import DmComposer from '@/features/home/components/lobby/dm/DmComposer.vue';
import type { DirectMessage } from '@/api/dm';
import { AttachmentComposeStore } from '@/shared/chat/attachment-compose';
import { useCallActivityStore } from '@/shared/call-activity.store';
import { clearVoiceNoteStores } from '@/shared/chat/voice-note-store';
import { stubFetch } from '../fixtures/fetch';
import { FakeMediaStream, FakeMediaStreamTrack } from '../helpers/fake-media';
import { stubMatchMedia } from '../helpers/match-media';
import { renderWithApp } from '../helpers/render';

const PEER = '22222222-2222-4222-8222-222222222222';
const SELF = '11111111-1111-4111-8111-111111111111';

interface Props {
  portrait?: boolean;
  editing?: { id: string; text: string } | null;
  replyTarget?: DirectMessage | null;
  'onUpdate:replyTarget'?: (target: DirectMessage | null) => void;
  media?: AttachmentComposeStore | null;
  onSaveEdit?: (text: string) => void;
  onCancelEdit?: () => void;
}

async function mount(props: Props = {}) {
  const Host = defineComponent({
    setup() {
      provideLobby(useLobbyStore());
      return () =>
        h(DmComposer, {
          peerId: PEER,
          selfId: SELF,
          peerName: 'Боб',
          media: null,
          typingLabel: '',
          onEditLast: () => false,
          ...props
        });
    }
  });
  return renderWithApp(Host);
}

let tracks: FakeMediaStreamTrack[] = [];
let closed = 0;
let uploads: Array<'ok' | 'fail'> = [];

function stubRecording({ permission = true } = {}): void {
  vi.stubGlobal(
    'MediaRecorder',
    class {
      static isTypeSupported = (type: string) => type === 'audio/mp4';
      state = 'inactive';
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['audio']) });
        queueMicrotask(() => this.onstop?.());
      }
    }
  );
  vi.stubGlobal(
    'AudioContext',
    class {
      resume = () => Promise.resolve();
      close = () => {
        closed += 1;
        return Promise.resolve();
      };
      createMediaStreamSource = () => ({ connect: () => {} });
      createAnalyser = () => ({
        fftSize: 0,
        getByteTimeDomainData: (samples: Uint8Array) => samples.fill(192)
      });
    }
  );
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: () => {
        if (!permission) return Promise.reject(new DOMException('no', 'NotAllowedError'));
        const track = new FakeMediaStreamTrack('mic', 'audio');
        tracks.push(track);
        return Promise.resolve(new FakeMediaStream([track]));
      }
    }
  });
  const slot = {
    ok: true,
    attachment: {
      id: 'voice-1',
      context: 'dm',
      state: 'pending',
      mimeType: 'audio/mp4',
      bytes: 5,
      width: null,
      height: null,
      failureCode: null,
      createdAt: null,
      updatedAt: null,
      kind: 'file'
    }
  };
  vi.stubGlobal(
    'XMLHttpRequest',
    class {
      upload = {};
      status = 200;
      responseText = '';
      onload?: () => void;
      onerror?: () => void;
      open() {}
      setRequestHeader() {}
      abort() {}
      send() {
        const outcome = uploads.shift() ?? 'ok';
        queueMicrotask(() => {
          if (outcome === 'fail') return this.onerror?.();
          this.responseText = JSON.stringify({ ...slot, attachment: { ...slot.attachment, state: 'ready' } });
          this.onload?.();
        });
      }
    }
  );
  stubFetch({
    'POST /api/media/attachments': { body: slot },
    'DELETE /api/media/attachments/voice-1': { body: slot }
  });
}

/** Moves the clock the recorder measures with. */
function later(milliseconds: number): void {
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now + milliseconds);
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  );
  stubMatchMedia();
  localStorage.clear();
  clearVoiceNoteStores();
  tracks = [];
  closed = 0;
  uploads = [];
});

// A frozen clock left behind would make Vue drop later clicks.
afterEach(() => vi.restoreAllMocks());

const field = () => screen.getByRole('textbox');

test('a phone does not take focus when the thread opens, a desktop does', async () => {
  const phone = await mount({ portrait: true });
  await new Promise((resolve) => setTimeout(resolve));
  expect(document.activeElement).not.toBe(field());
  expect(field().getAttribute('aria-placeholder')).toBe('Сообщение');
  phone.unmount();
  await mount();
  await vi.waitFor(() => expect(document.activeElement).toBe(field()));
});

test('Enter breaks the line on a touch keyboard and the key says so', async () => {
  stubMatchMedia(['(pointer: coarse)']);
  await mount({ portrait: true });
  expect(field().getAttribute('enterkeyhint')).toBe('enter');
  const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  field().dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
});

test('without a recorder in the browser there is no microphone button', async () => {
  vi.stubGlobal('MediaRecorder', undefined);
  await mount({ portrait: true });
  expect(screen.queryByRole('button', { name: 'Записать голосовое' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Отправить' })).toBeTruthy();
});

test('the microphone gives way to send as soon as something is written', async () => {
  stubRecording();
  await mount();
  expect(screen.queryByRole('button', { name: 'Отправить' })).toBeNull();
  await userEvent.type(field(), 'Привет');
  expect(screen.queryByRole('button', { name: 'Записать голосовое' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Отправить' })).toBeTruthy();
});

test('recording is not offered during a call', async () => {
  stubRecording();
  await mount();
  useCallActivityStore().active = true;
  await vi.waitFor(() =>
    expect(screen.getByRole('button', { name: /Записать голосовое/ }).hasAttribute('disabled')).toBe(true)
  );
});

test('a refused microphone is explained and leaves the composer as it was', async () => {
  stubRecording({ permission: false });
  const { useToastsStore } = await import('@/features/home/model/toasts.store');
  await mount();
  await userEvent.click(screen.getByRole('button', { name: 'Записать голосовое' }));
  await vi.waitFor(() =>
    expect(useToastsStore().items.map((toast) => toast.message)).toContain(
      'Нет доступа к микрофону, разрешите его в настройках браузера'
    )
  );
  expect(screen.getByRole('button', { name: 'Записать голосовое' })).toBeTruthy();
  expect(closed).toBe(1);
});

test('deleting a recording closes the microphone', async () => {
  stubRecording();
  await mount({ portrait: true });
  await userEvent.click(screen.getByRole('button', { name: 'Записать голосовое' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Удалить запись' }));
  await vi.waitFor(() => expect(tracks[0]?.readyState).toBe('ended'));
  expect(closed).toBe(1);
  expect(screen.queryByRole('group', { name: 'Запись голосового сообщения' })).toBeNull();
});

test('a recording under a second is dropped', async () => {
  stubRecording();
  await mount();
  await userEvent.click(screen.getByRole('button', { name: 'Записать голосовое' }));
  const bar = await screen.findByRole('group', { name: 'Запись голосового сообщения' });
  await userEvent.click(within(bar).getByRole('button', { name: 'Отправить' }));
  const { useToastsStore } = await import('@/features/home/model/toasts.store');
  await vi.waitFor(() =>
    expect(useToastsStore().items.map((toast) => toast.message)).toContain('Запись слишком короткая')
  );
  expect(tracks[0]?.readyState).toBe('ended');
});

test('a failed upload keeps the recording and sends it on retry', async () => {
  stubRecording();
  uploads = ['fail', 'ok'];
  await mount();
  const enqueue = vi.spyOn(useLobbyStore().outboxFor(PEER), 'enqueue').mockImplementation(() => {});
  await userEvent.click(screen.getByRole('button', { name: 'Записать голосовое' }));
  const bar = await screen.findByRole('group', { name: 'Запись голосового сообщения' });
  later(3000);
  await userEvent.click(within(bar).getByRole('button', { name: 'Отправить' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(tracks[0]?.readyState).toBe('ended');
  expect(enqueue).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Повторить отправку' }));
  await vi.waitFor(() =>
    expect(enqueue).toHaveBeenCalledWith({ text: '', attachmentIds: ['voice-1'], replyTo: undefined })
  );
});

test('a reply outlives a recording that was too short and goes with one that was sent', async () => {
  stubRecording();
  const target: DirectMessage = {
    id: 'm1',
    senderId: PEER,
    recipientId: SELF,
    body: 'Вопрос',
    createdAt: 1,
    editedAt: null,
    readAt: null,
    invite: null
  };
  const update = vi.fn();
  await mount({ replyTarget: target, 'onUpdate:replyTarget': update });
  const enqueue = vi.spyOn(useLobbyStore().outboxFor(PEER), 'enqueue').mockImplementation(() => {});
  const send = async () => {
    const bar = await screen.findByRole('group', { name: 'Запись голосового сообщения' });
    return within(bar).getByRole('button', { name: 'Отправить' });
  };
  await userEvent.click(screen.getByRole('button', { name: 'Записать голосовое' }));
  await userEvent.click(await send());
  const again = await screen.findByRole('button', { name: 'Записать голосовое' });
  expect(update).not.toHaveBeenCalled();

  await userEvent.click(again);
  const button = await send();
  later(3000);
  // Twice, as a hurried finger does.
  button.click();
  button.click();
  await vi.waitFor(() =>
    expect(enqueue).toHaveBeenCalledWith({ text: '', attachmentIds: ['voice-1'], replyTo: { messageId: 'm1' } })
  );
  await vi.waitFor(() => expect(update).toHaveBeenCalledWith(null));
  expect(enqueue).toHaveBeenCalledOnce();
});

test('an edit takes the composer from a kept recording, which comes back after it', async () => {
  stubRecording();
  const first = await mount({ portrait: true });
  await userEvent.click(screen.getByRole('button', { name: 'Записать голосовое' }));
  await screen.findByRole('group', { name: 'Запись голосового сообщения' });
  later(2000);
  first.unmount();
  const edit = await mount({ portrait: true, editing: { id: 'm1', text: 'Старый текст' } });
  expect(screen.getByRole('button', { name: 'Сохранить' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Удалить запись' })).toBeNull();
  edit.unmount();
  await mount({ portrait: true });
  expect(await screen.findByRole('button', { name: 'Удалить запись' })).toBeTruthy();
});

test('leaving the thread stops the microphone and keeps the recording for the return', async () => {
  stubRecording();
  const first = await mount();
  await userEvent.click(screen.getByRole('button', { name: 'Записать голосовое' }));
  await screen.findByRole('group', { name: 'Запись голосового сообщения' });
  later(2000);
  first.unmount();
  await vi.waitFor(() => expect(tracks[0]?.readyState).toBe('ended'));
  await mount();
  expect(await screen.findByRole('button', { name: 'Удалить запись' })).toBeTruthy();
});

test('an edit on a phone happens in the composer and leaves the draft alone', async () => {
  const onSaveEdit = vi.fn();
  const onCancelEdit = vi.fn();
  localStorage.clear();
  const view = await mount({ portrait: true, editing: { id: 'm1', text: 'Старый текст' }, onSaveEdit, onCancelEdit });
  expect(screen.getByText('Изменение сообщения')).toBeTruthy();
  await vi.waitFor(() => expect(field().textContent).toBe('Старый текст'));
  await userEvent.type(field(), '!');
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
  expect(onSaveEdit).toHaveBeenCalledWith('Старый текст!');
  await userEvent.click(screen.getByRole('button', { name: 'Отменить изменение' }));
  expect(onCancelEdit).toHaveBeenCalledOnce();
  view.unmount();
  await mount({ portrait: true });
  expect(field().textContent).toBe('');
});

test('the phone emoji panel replaces the keyboard and toggles back', async () => {
  await mount({ portrait: true });
  field().focus();
  await userEvent.click(screen.getByRole('button', { name: 'Эмодзи' }));
  const panel = screen.getByRole('group', { name: 'Выбор эмодзи' });
  expect(document.activeElement).not.toBe(field());
  const emoji = within(panel).getAllByRole('gridcell')[0];
  if (!emoji) throw new Error('no emoji');
  await userEvent.click(emoji);
  expect(document.activeElement).not.toBe(field());
  expect(field().querySelector('img')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Клавиатура' }));
  expect(screen.queryByRole('group', { name: 'Выбор эмодзи' })).toBeNull();
  expect(document.activeElement).toBe(field());
});

test('phone attachments open a sheet with gallery, camera and file', async () => {
  const media = new AttachmentComposeStore('dm', 'phone-sheet');
  const addFiles = vi.spyOn(media, 'addFiles').mockResolvedValue(undefined);
  const view = await mount({ portrait: true, media });
  media.drafts = [
    {
      id: 'photo-1',
      context: 'dm',
      state: 'ready',
      mimeType: 'image/png',
      bytes: 1,
      width: 1,
      height: 1,
      failureCode: null,
      createdAt: null,
      updatedAt: null,
      file: null,
      previewUrl: null,
      progress: 1,
      error: null
    }
  ];
  await vi.waitFor(() => expect(field().getAttribute('aria-placeholder')).toBe('Добавить подпись…'));
  await userEvent.click(screen.getByRole('button', { name: 'Добавить вложение' }));
  const sheet = await screen.findByRole('dialog', { name: 'Добавить вложение' });
  const camera = view.baseElement.querySelector('input[capture="environment"]');
  if (!(camera instanceof HTMLInputElement)) throw new Error('no camera input');
  const open = vi.spyOn(camera, 'click');
  expect(within(sheet).getByRole('button', { name: 'Фото' })).toBeTruthy();
  expect(within(sheet).getByRole('button', { name: 'Файл' })).toBeTruthy();
  await userEvent.click(within(sheet).getByRole('button', { name: 'Камера' }));
  expect(open).toHaveBeenCalledOnce();
  await userEvent.upload(camera, new File(['x'], 'shot.jpg', { type: 'image/jpeg' }));
  expect(addFiles).toHaveBeenCalledOnce();
});
