// Images attached in a chat composer: which files are accepted, what happens
// when an upload fails, and how drafts survive a reload.

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useSessionStore } from '@/features/auth/session.store';
import { clearAttachmentComposeStores, getAttachmentComposeStore } from '@/shared/chat/attachment-compose-stores';
import { AttachmentDrop } from '@/shared/chat/attachment-drop';
import { pasteAttachments } from '@/shared/chat/composer-input';
import { ApiError } from '@/api/client';
import { CHAT_FILE_MAX_BYTES } from '@voiceroom/shared/contracts/media';
import { OFFICIAL_ACCOUNT_ID } from '@voiceroom/shared/official-account';
import { authUser } from '../fixtures/users';

let nextId = 0;
const uploads = new Map<string, 'ready' | 'fail'>();
vi.mock('@/api/attachments', () => ({
  createAttachmentSlot: vi.fn(async ({ context }: { context: string }) => ({
    id: `att-${++nextId}`,
    context,
    state: 'pending'
  })),
  uploadAttachmentContent: vi.fn(async (id: string) => {
    if (uploads.get(id) === 'fail') throw new Error('Сеть недоступна');
    return { id, state: 'ready' };
  }),
  getAttachmentStatus: vi.fn(async (id: string) => ({ id, context: 'dm', state: 'ready' })),
  retryAttachment: vi.fn(async (id: string) => ({ id, state: 'ready' })),
  deleteAttachment: vi.fn(async () => {})
}));

const api = await import('@/api/attachments');
const { AttachmentComposeStore, dataTransferHasFiles, filesFromDataTransfer } =
  await import('@/shared/chat/attachment-compose');

const image = (name = 'a.png', type = 'image/png', size = 100) => new File([new Uint8Array(size)], name, { type });
const report = new File(['VoiceRoom diagnostics'], 'voiceroom-diagnostics-2026-11-28-1421.txt', {
  type: 'text/plain'
});

beforeEach(() => {
  setActivePinia(createPinia());
  clearAttachmentComposeStores();
  localStorage.clear();
  nextId = 0;
  uploads.clear();
  vi.clearAllMocks();
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:preview', revokeObjectURL: vi.fn() }));
});
afterEach(() => vi.unstubAllGlobals());

const REQUIREMENTS = 'Поддерживаются JPEG, PNG, WebP, GIF, AVIF и TIFF размером до 20 МБ';

test('supported images up to 20 MiB are accepted and oversized or unsupported images are refused', async () => {
  const store = new AttachmentComposeStore('dm', 'peer-1');
  const bytes = 20 * 1024 * 1024;
  await store.addFiles([image('a.png', 'image/png', bytes), image('b.tiff', 'image/tiff'), image('c.AVIF', '')]);
  expect(store.drafts.map((draft) => draft.state)).toEqual(['ready', 'ready', 'ready']);
  expect(store.canSend).toBe(true);

  await expect(store.addFiles([image('d.png', 'image/png', bytes + 1)])).rejects.toThrow(REQUIREMENTS);
  await expect(store.addFiles([image('d.png', 'text/plain')])).rejects.toThrow(REQUIREMENTS);
  await expect(store.addFiles([image('d.bmp', 'image/bmp')])).rejects.toThrow(REQUIREMENTS);
  await expect(store.addFiles([image('d.BMP', '')])).rejects.toThrow(REQUIREMENTS);
  expect(api.uploadAttachmentContent).toHaveBeenCalledTimes(3);
});

function transfer(files: File[]): DataTransfer {
  vi.stubGlobal('DataTransfer', class {});
  return Object.assign(new DataTransfer(), {
    files,
    items: files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file })),
    types: ['Files']
  });
}

test.each(['paste', 'drop'])('%s uploads GIF and AVIF (including when AVIF has no MIME type)', async (method) => {
  const store = new AttachmentComposeStore('room', 'room-1');
  const onError = vi.fn();
  const typelessAvif = image('c.avif', '');
  const files = [image('a.gif', 'image/gif'), image('b.avif', 'image/avif'), typelessAvif];
  const data = transfer(files);
  vi.stubGlobal('ClipboardEvent', class extends Event {});
  vi.stubGlobal('DragEvent', class extends Event {});

  if (method === 'paste') {
    // Clipboard implementations can expose files through items only.
    const clipboardData = Object.assign(data, { files: [] });
    await pasteAttachments(
      store,
      Object.assign(new ClipboardEvent('paste', { cancelable: true }), { clipboardData }),
      onError
    );
  } else {
    const drop = new AttachmentDrop({ media: () => store, onError });
    const event = (type: string, dataTransfer: DataTransfer) =>
      Object.assign(new DragEvent(type, { cancelable: true }), { dataTransfer });
    drop.enter(event('dragenter', Object.assign(transfer([typelessAvif]), { files: [] })));
    expect(drop.active).toBe(true);
    await drop.drop(event('drop', data));
    expect(drop.active).toBe(false);
  }

  expect(onError).not.toHaveBeenCalled();
  expect(vi.mocked(api.uploadAttachmentContent).mock.calls.map(([, file]) => file)).toEqual(files);
  expect(store.readyIds).toEqual(['att-1', 'att-2', 'att-3']);
});

test.each([
  ['a.heic', 'image/heic'],
  ['a.bmp', 'image/bmp'],
  ['a.svg', 'image/svg+xml']
])('%s is refused on paste and drop with the new message', async (name, type) => {
  const store = new AttachmentComposeStore('room', 'room-1');
  const onError = vi.fn<(message: string) => void>();
  const data = transfer([image(name, type)]);
  vi.stubGlobal('ClipboardEvent', class extends Event {});
  vi.stubGlobal('DragEvent', class extends Event {});
  await pasteAttachments(
    store,
    Object.assign(new ClipboardEvent('paste', { cancelable: true }), { clipboardData: data }),
    onError
  );
  await new AttachmentDrop({ media: () => store, onError }).drop(
    Object.assign(new DragEvent('drop', { cancelable: true }), { dataTransfer: data })
  );
  expect(onError.mock.calls).toEqual([[REQUIREMENTS], [REQUIREMENTS]]);
  expect(api.createAttachmentSlot).not.toHaveBeenCalled();
});

test('at most four images are attached', async () => {
  const store = new AttachmentComposeStore('dm', 'peer-1');
  await store.addFiles([image('1.png'), image('2.png'), image('3.png'), image('4.png'), image('5.png')]);
  expect(store.drafts).toHaveLength(4);
});

test('enabled chat reserves images, ordinary files and HEIF under one four-attachment cap', async () => {
  const store = new AttachmentComposeStore('dm', 'peer-1', undefined, true);
  await store.addDiagnostics(async () => report);
  const heif = image('phone.HEIF', 'image/jpeg');
  const zip = image('archive.zip', 'application/zip');
  await store.addFiles([image(), zip, heif, image('extra.png')]);
  expect(store.drafts.map((draft) => [draft.kind, draft.previewUrl])).toEqual([
    ['diagnostics', null],
    ['image', 'blob:preview'],
    ['file', null],
    ['file', null]
  ]);
  expect(api.createAttachmentSlot).toHaveBeenNthCalledWith(
    3,
    expect.objectContaining({ kind: 'file', name: zip.name, mimeType: zip.type, bytes: zip.size }),
    expect.any(AbortSignal)
  );
  expect(api.createAttachmentSlot).toHaveBeenCalledTimes(4);
  store.chatFiles = false;
  expect(store.readyIds).toEqual(['att-1', 'att-2']);
});

test.each(['media_type_unsupported', 'media_invalid_image', 'media_pixel_limit', 'media_too_large'])(
  'an image rejected with %s uploads as a file using the same bytes and one draft',
  async (code) => {
    const store = new AttachmentComposeStore('room', 'room-a', undefined, true);
    const file = image();
    vi.mocked(api.uploadAttachmentContent).mockRejectedValueOnce(new ApiError('Rejected image', 415, { code }));
    await store.addFiles([file]);
    expect(api.deleteAttachment).toHaveBeenCalledWith('att-1', expect.any(AbortSignal));
    expect(vi.mocked(api.uploadAttachmentContent).mock.calls.map(([id, bytes]) => [id, bytes])).toEqual([
      ['att-1', file],
      ['att-2', file]
    ]);
    expect(store.drafts).toMatchObject([{ id: 'att-2', kind: 'file', state: 'ready' }]);
    expect(store.lastError).toBeNull();
  }
);

test('a failed image processing status can trigger fallback after the upload is accepted', async () => {
  const store = new AttachmentComposeStore('room', 'room-a', undefined, true);
  const file = image();
  const uploaded = { ...(await api.getAttachmentStatus('att-1')), context: 'room' as const };
  vi.mocked(api.uploadAttachmentContent).mockResolvedValueOnce({ ...uploaded, state: 'processing' });
  vi.mocked(api.getAttachmentStatus).mockResolvedValueOnce({
    ...uploaded,
    state: 'failed',
    failureCode: 'media_invalid_image'
  });
  vi.useFakeTimers();
  try {
    const operation = store.addFiles([file]);
    await vi.advanceTimersByTimeAsync(1_000);
    await operation;
    expect(store.drafts).toMatchObject([{ id: 'att-2', kind: 'file', state: 'ready' }]);
    expect(store.drafts[0]?.file).toBe(file);
  } finally {
    vi.useRealTimers();
  }
});

test('the file size limit accepts an oversized image as a file and rejects anything above 25 MiB', async () => {
  const store = new AttachmentComposeStore('dm', 'peer-1', undefined, true);
  await store.addFiles([image('large.jpg', 'image/jpeg', CHAT_FILE_MAX_BYTES)]);
  expect(store.drafts).toMatchObject([{ kind: 'file', state: 'ready' }]);
  await expect(store.addFiles([image('large.zip', 'application/zip', CHAT_FILE_MAX_BYTES + 1)])).rejects.toThrow(
    'Файл больше 25 МБ'
  );
  expect(api.createAttachmentSlot).toHaveBeenCalledTimes(1);
});

test('paste and drop accept ordinary files only when enabled', async () => {
  const store = new AttachmentComposeStore('dm', 'peer-1');
  const zip = image('archive.zip', 'application/zip');
  const onError = vi.fn();
  vi.stubGlobal('ClipboardEvent', class extends Event {});
  vi.stubGlobal('DragEvent', class extends Event {});
  const data = transfer([zip]);
  const paste = () => Object.assign(new ClipboardEvent('paste', { cancelable: true }), { clipboardData: data });
  const drag = (name: string) => Object.assign(new DragEvent(name, { cancelable: true }), { dataTransfer: data });
  const drop = new AttachmentDrop({ media: () => store, onError });

  const disabledPaste = paste();
  await pasteAttachments(store, disabledPaste, onError);
  drop.enter(drag('dragenter'));
  expect(drop.active).toBe(false);
  await drop.drop(drag('drop'));
  expect(disabledPaste.defaultPrevented).toBe(false);
  expect(api.createAttachmentSlot).not.toHaveBeenCalled();

  store.chatFiles = true;
  const enabledPaste = paste();
  await pasteAttachments(store, enabledPaste, onError);
  expect(enabledPaste.defaultPrevented).toBe(true);
  drop.enter(drag('dragenter'));
  expect(drop.active).toBe(true);
  await drop.drop(drag('drop'));
  expect(store.drafts.map((draft) => draft.kind)).toEqual(['file', 'file']);
  expect(onError).not.toHaveBeenCalled();
});

test('a failed file upload keeps its draft and retries the original file with a new slot', async () => {
  const store = new AttachmentComposeStore('room', 'room-a', undefined, true);
  const file = image('archive.zip', 'application/zip');
  uploads.set('att-1', 'fail');
  await store.addFiles([file]);
  expect(store.drafts).toMatchObject([{ id: 'att-1', kind: 'file', state: 'failed' }]);
  const [failed] = store.drafts;
  if (!failed) throw new Error('Missing failed draft');
  await store.retry(failed);
  expect(api.deleteAttachment).toHaveBeenCalledWith('att-1', expect.any(AbortSignal));
  expect(api.retryAttachment).not.toHaveBeenCalled();
  expect(store.drafts).toMatchObject([{ id: 'att-2', kind: 'file', state: 'ready' }]);
  expect(store.drafts[0]?.file).toBe(file);
});

test('a failed upload removes its draft, deletes the slot and reports the error', async () => {
  uploads.set('att-1', 'fail');
  const store = new AttachmentComposeStore('dm', 'peer-1');
  await store.addFiles([image()]);
  expect(store.drafts).toEqual([]);
  expect(store.lastError).toBe('Сеть недоступна');
  expect(api.deleteAttachment).toHaveBeenCalledWith('att-1', expect.any(AbortSignal));
  expect(localStorage.getItem('voice-room:attachment-drafts:dm:peer-1')).toBeNull();
});

test('attached images survive a reload of the composer', async () => {
  const first = new AttachmentComposeStore('dm', 'peer-1');
  await first.addFiles([image('1.png'), image('2.png')]);
  first.move(1, 0);
  expect(JSON.parse(localStorage.getItem('voice-room:attachment-drafts:dm:peer-1') ?? '[]')).toEqual([
    'att-2',
    'att-1'
  ]);

  const reloaded = new AttachmentComposeStore('dm', 'peer-1');
  await vi.waitFor(() => expect(reloaded.drafts.map((draft) => draft.id)).toEqual(['att-2', 'att-1']));
  expect(reloaded.readyIds).toEqual(['att-2', 'att-1']);
});

test('discarding the composer deletes every uploaded image', async () => {
  const store = new AttachmentComposeStore('room', 'room-a');
  await store.addFiles([image('1.png'), image('2.png')]);
  store.discard();
  expect(store.drafts).toEqual([]);
  expect(vi.mocked(api.deleteAttachment).mock.calls.map(([id]) => id)).toEqual(['att-1', 'att-2']);
});

test('drag and drop recognises image files only', () => {
  // jsdom has no DataTransfer: a plain class stands in for it.
  vi.stubGlobal('DataTransfer', class {});
  const data = Object.assign(new DataTransfer(), {
    files: [image('a.png'), image('b.txt', 'text/plain')],
    items: [{ kind: 'file', type: 'image/png' }],
    types: ['Files']
  });
  expect(filesFromDataTransfer(data, false).map((file) => file.name)).toEqual(['a.png']);
  expect(dataTransferHasFiles(data, false)).toBe(true);
  expect(
    dataTransferHasFiles(
      Object.assign(new DataTransfer(), {
        files: [],
        items: [{ kind: 'string', type: 'text/plain' }],
        types: ['text/plain']
      }),
      false
    )
  ).toBe(false);
});

test('a generated report is reserved as diagnostics, stays out of the image preview and is ready to send', async () => {
  const store = new AttachmentComposeStore('dm', 'support');

  await expect(store.addFiles([report])).rejects.toThrow();
  const upload = store.addDiagnostics(async () => report);
  expect(store.busy).toBe(true);
  await store.addFiles([image()]);
  const duplicate = vi.fn(async () => report);
  await store.addDiagnostics(duplicate);
  await upload;
  expect(duplicate).not.toHaveBeenCalled();
  expect(api.createAttachmentSlot).toHaveBeenCalledWith(
    expect.objectContaining({ context: 'dm', kind: 'diagnostics' }),
    expect.any(AbortSignal)
  );
  expect(api.uploadAttachmentContent).toHaveBeenCalledWith(
    'att-1',
    report,
    expect.any(Function),
    expect.any(AbortSignal),
    'diagnostics'
  );
  expect(store.drafts[0]).toMatchObject({ kind: 'diagnostics', state: 'ready', previewUrl: null });
  expect(store.readyIds).toEqual(['att-1']);
  expect(store.busy).toBe(false);
});

test('switching accounts during a deferred report build prevents all later requests and draft storage', async () => {
  const session = useSessionStore();
  session.setUser(authUser({ id: 'account-a' }));
  const first = getAttachmentComposeStore('dm', OFFICIAL_ACCOUNT_ID, 'account-a');
  const deferred = Promise.withResolvers<File>();
  const build = vi.fn((_signal: AbortSignal) => deferred.promise);
  const operation = first.addDiagnostics(build);
  expect(first.busy).toBe(true);
  session.clearSession();
  session.setUser(authUser({ id: 'account-b' }));
  const second = getAttachmentComposeStore('dm', OFFICIAL_ACCOUNT_ID, 'account-b');
  deferred.resolve(report);
  await operation;
  expect(build.mock.calls[0]?.[0].aborted).toBe(true);
  expect(api.createAttachmentSlot).not.toHaveBeenCalled();
  expect(api.uploadAttachmentContent).not.toHaveBeenCalled();
  expect(first.busy).toBe(false);
  expect(second.drafts).toEqual([]);
  expect(Object.keys(localStorage).filter((key) => key.startsWith('voice-room:attachment-drafts:'))).toEqual([]);
});

test.each(['reservation', 'upload'])('a direct account switch aborts the active diagnostics %s', async (phase) => {
  const session = useSessionStore();
  session.setUser(authUser({ id: 'account-a' }));
  const store = getAttachmentComposeStore('dm', OFFICIAL_ACCOUNT_ID, 'account-a');
  const started = Promise.withResolvers<AbortSignal | undefined>();
  const waitForAbort = (signal: AbortSignal | undefined) =>
    new Promise<never>((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new DOMException('Upload aborted', 'AbortError')), { once: true });
      started.resolve(signal);
    });
  if (phase === 'reservation') {
    vi.mocked(api.createAttachmentSlot).mockImplementationOnce((_input, signal) => waitForAbort(signal));
  } else {
    vi.mocked(api.uploadAttachmentContent).mockImplementationOnce((_id, _file, _progress, signal) =>
      waitForAbort(signal)
    );
  }
  const upload = store.addDiagnostics(async () => report);
  const signal = await started.promise;
  session.setUser(authUser({ id: 'account-b' }));
  await upload;
  expect(signal?.aborted).toBe(true);
  if (phase === 'reservation') expect(api.uploadAttachmentContent).not.toHaveBeenCalled();
  expect(api.deleteAttachment).not.toHaveBeenCalled();
  expect(store.drafts).toEqual([]);
  expect(Object.keys(localStorage).filter((key) => key.startsWith('voice-room:attachment-drafts:'))).toEqual([]);
});

test('opening the same chat as another account does not restore the first account’s draft', async () => {
  const first = getAttachmentComposeStore('dm', OFFICIAL_ACCOUNT_ID, 'account-a');
  await first.addDiagnostics(async () => report);
  expect(localStorage.getItem(`voice-room:attachment-drafts:account:account-a:dm:${OFFICIAL_ACCOUNT_ID}`)).toBe(
    '["att-1"]'
  );
  const second = getAttachmentComposeStore('dm', OFFICIAL_ACCOUNT_ID, 'account-b');
  expect(second.drafts).toEqual([]);
  expect(api.getAttachmentStatus).not.toHaveBeenCalled();
});

test('an empty, oversized or non-text report never reserves a slot', async () => {
  const store = new AttachmentComposeStore('dm', 'support');
  for (const report of [image(), image('empty.txt', 'text/plain', 0), image('large.txt', 'text/plain', 524289)]) {
    await expect(store.addDiagnostics(async () => report)).rejects.toThrow('Не удалось приложить диагностику');
    expect(store.busy).toBe(false);
  }
  expect(api.createAttachmentSlot).not.toHaveBeenCalled();
});
