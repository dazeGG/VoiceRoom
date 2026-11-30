import { render, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import AttachmentComposer from '@/shared/chat/AttachmentComposer.vue';
import AttachmentUploadControl from '@/shared/chat/AttachmentUploadControl.vue';
import { AttachmentComposeStore, type ComposeDraft } from '@/shared/chat/attachment-compose';

function draft(id: string, overrides: Partial<ComposeDraft> = {}): ComposeDraft {
  return {
    id,
    context: 'dm',
    state: 'ready',
    mimeType: 'image/webp',
    bytes: 15,
    width: 24,
    height: 24,
    createdAt: null,
    updatedAt: null,
    failureCode: null,
    file: null,
    previewUrl: null,
    progress: 0,
    error: null,
    ...overrides
  };
}

test('photos still open and offer retry and removal as their state changes', async () => {
  const store = new AttachmentComposeStore('dm', 'photo-controls');
  store.drafts = [
    draft('photo-ready', { mimeType: 'image/tiff', previewUrl: 'blob:local-tiff' }),
    draft('photo-failed', { state: 'failed', error: 'Offline' }),
    draft('photo-processing', { state: 'processing' })
  ];
  const remove = vi.spyOn(store, 'remove').mockResolvedValue(undefined);
  const retry = vi.spyOn(store, 'retry').mockResolvedValue(undefined);
  render(AttachmentComposer, { props: { store } });
  expect(screen.getByRole('img', { name: 'Изображение 1' }).getAttribute('src')).toBe(
    '/api/media/attachments/photo-ready/preview'
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Открыть изображение 1' }));
  const viewer = await screen.findByRole('dialog');
  expect(within(viewer).getByAltText('Изображение').getAttribute('src')).toBe(
    '/api/media/attachments/photo-ready/processed'
  );
  await user.click(within(viewer).getByRole('button', { name: 'Закрыть просмотр' }));
  expect(screen.getByRole('progressbar', { name: 'Обработка изображения' })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Повторить загрузку' }));
  expect(retry).toHaveBeenCalledWith(expect.objectContaining({ id: 'photo-failed' }));
  await user.click(screen.getByRole('button', { name: 'Удалить изображение 1' }));
  expect(remove).toHaveBeenCalledWith(expect.objectContaining({ id: 'photo-ready' }));
});

test('each photo draft carries its upload state as a modifier, a failed upload as failed', () => {
  const store = new AttachmentComposeStore('dm', 'photo-states');
  store.drafts = [
    draft('ready', { previewUrl: '/preview' }),
    draft('processing', { state: 'processing' }),
    draft('offline', { state: 'pending', error: 'Offline' })
  ];
  const { container } = render(AttachmentComposer, { props: { store } });
  const states = [...container.querySelectorAll('.attachment-composer__draft')].map((item) =>
    [...item.classList].find((name) => name.startsWith('attachment-composer__draft--'))
  );
  expect(states).toEqual([
    'attachment-composer__draft--ready',
    'attachment-composer__draft--processing',
    'attachment-composer__draft--failed'
  ]);
});

test('a failed diagnostics draft can be removed without an image or a download', async () => {
  const store = new AttachmentComposeStore('dm', 'diagnostics-controls');
  store.drafts = [
    draft('diagnostics', {
      kind: 'diagnostics',
      state: 'failed',
      bytes: null,
      name: null,
      width: null,
      height: null
    })
  ];
  const remove = vi.spyOn(store, 'remove').mockResolvedValue(undefined);
  render(AttachmentComposer, { props: { store } });
  expect(screen.getByText('Диагностика', { exact: true })).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Скачать файл' })).toBeNull();
  expect(screen.getByRole('progressbar', { name: 'Загрузка диагностики' })).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Удалить файл' }));
  expect(remove).toHaveBeenCalledWith(expect.objectContaining({ id: 'diagnostics' }));
});

test('the attach menu publishes a useful error if report generation fails', async () => {
  const store = new AttachmentComposeStore('dm', 'diagnostics-build-failure');
  const buildDiagnostics = vi
    .fn<() => Promise<File>>()
    .mockRejectedValueOnce(new Error('Device lookup failed'))
    .mockRejectedValueOnce(null);
  const onError = vi.fn();
  render(AttachmentUploadControl, { props: { store, buildDiagnostics, onError } });
  const user = userEvent.setup();
  for (const message of ['Device lookup failed', 'Не удалось приложить диагностику']) {
    await user.click(screen.getByRole('button', { name: 'Добавить вложение' }));
    await user.click(screen.getByRole('menuitem', { name: 'Приложить диагностику' }));
    await vi.waitFor(() => expect(onError).toHaveBeenLastCalledWith(message));
  }
});

test('the photo menu forwards selected files and shows an error if the upload fails', async () => {
  const store = new AttachmentComposeStore('room', 'photo-selection');
  const addFiles = vi.spyOn(store, 'addFiles').mockRejectedValue(new Error('Network unavailable'));
  const onError = vi.fn();
  const view = render(AttachmentUploadControl, { props: { store, onError } });
  const input = view.container.querySelector('input[type="file"]');
  if (!(input instanceof HTMLInputElement)) throw new Error('Missing image file input');
  const user = userEvent.setup();
  const photos = [new File(['image'], 'animation.gif', { type: 'image/gif' }), new File(['image'], 'photo.avif')];
  await user.click(screen.getByRole('button', { name: 'Добавить вложение' }));
  expect(screen.queryByRole('menuitem', { name: 'Прикрепить файл' })).toBeNull();
  await user.click(screen.getByRole('menuitem', { name: 'Загрузить фото' }));
  await user.upload(input, photos);
  expect(addFiles).toHaveBeenCalledWith(photos);
  expect(onError).toHaveBeenCalledWith('Network unavailable');
});

test('the file menu picks several files of any type while the photo option remains available', async () => {
  const store = new AttachmentComposeStore('room', 'file-selection', undefined, true);
  const addFiles = vi.spyOn(store, 'addFiles').mockResolvedValue(undefined);
  render(AttachmentUploadControl, { props: { store } });
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Добавить вложение' }));
  expect(screen.getByRole('menuitem', { name: 'Загрузить фото' })).toBeTruthy();
  await user.click(screen.getByRole('menuitem', { name: 'Прикрепить файл' }));
  const input = screen.getByLabelText('Прикрепить файл', { selector: 'input' });
  expect(input.hasAttribute('accept')).toBe(false);
  expect(input.hasAttribute('multiple')).toBe(true);
  const files = [new File(['archive'], 'a.zip'), new File(['text'], 'b.txt', { type: 'text/plain' })];
  await user.upload(input, files);
  expect(addFiles).toHaveBeenCalledWith(files);
});

test('a failed file draft shows its upload status and offers retry and removal', async () => {
  const store = new AttachmentComposeStore('dm', 'file-controls', undefined, true);
  const file = new File(['archive'], 'archive.zip', { type: 'application/zip' });
  const failed = draft('archive', { kind: 'file', state: 'failed', file, error: 'Offline', progress: 0.4 });
  store.drafts = [failed];
  const remove = vi.spyOn(store, 'remove').mockResolvedValue(undefined);
  const retry = vi.spyOn(store, 'retry').mockResolvedValue(undefined);
  render(AttachmentComposer, { props: { store } });
  expect(screen.getByTitle(file.name).textContent).toBe(file.name);
  expect(screen.getByRole('progressbar', { name: 'Загрузка файла' }).getAttribute('aria-valuenow')).toBe('40');
  expect(screen.queryByRole('img')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Повторить загрузку' }));
  await userEvent.click(screen.getByRole('button', { name: 'Удалить файл' }));
  expect(retry).toHaveBeenCalledWith(failed);
  expect(remove).toHaveBeenCalledWith(failed);
});
