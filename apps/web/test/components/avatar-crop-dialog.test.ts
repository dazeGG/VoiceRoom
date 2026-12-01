import { render, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import AvatarCropDialog from '@/shared/components/AvatarCropDialog/AvatarCropDialog.vue';
import { stubCanvasAndImages } from '../helpers/fake-canvas.ts';
import { stubOverlayDom } from '../helpers/overlay-dom';

beforeEach(stubOverlayDom);

vi.mock(
  '@/shared/components/AvatarCropDialog/canvas-2d.ts',
  async () => (await import('../helpers/fake-canvas.ts')).fakeCanvas2d
);

afterEach(() => {
  vi.restoreAllMocks();
});

function renderDialog(onSave = vi.fn(async (_blob: Blob) => {}), exportSize?: 128) {
  const file = new File(['picture'], 'me.png', { type: 'image/png' });
  const onClose = vi.fn();
  render(AvatarCropDialog, {
    props: {
      open: true,
      file,
      name: 'Аня',
      shape: 'circle',
      kind: 'user',
      title: 'Аватар профиля',
      onClose,
      onSave,
      ...(exportSize && { exportSize })
    }
  });
  return { onSave, onClose };
}

test('the crop is exported as a 256px webp square once the picked image has loaded', async () => {
  const { exports } = stubCanvasAndImages();
  const { onSave } = renderDialog();

  const done = await screen.findByRole('button', { name: 'Готово' });
  expect(screen.getByRole('heading', { name: /^Аня/ })).toBeTruthy();
  expect(screen.getByText('плитка разговора').tagName).toBe('FIGCAPTION');
  await vi.waitFor(() => expect(done).toHaveProperty('disabled', false));
  await userEvent.click(done);

  expect(exports).toEqual([{ width: 256, height: 256, type: 'image/webp' }]);
  expect(onSave).toHaveBeenCalledTimes(1);
  const blob = onSave.mock.calls[0]?.[0];
  expect(blob).toBeInstanceOf(Blob);
  expect(blob?.type).toBe('image/webp');
});

test('the guest export scales the entire selected crop into the smaller image', async () => {
  const { context, exports } = stubCanvasAndImages();
  renderDialog(undefined, 128);
  const done = await screen.findByRole('button', { name: 'Готово' });
  await vi.waitFor(() => expect(done).toHaveProperty('disabled', false));
  await userEvent.click(done);

  expect(exports).toEqual([{ width: 128, height: 128, type: 'image/webp' }]);
  expect(vi.mocked(context.drawImage).mock.lastCall?.slice(1)).toEqual([0, 0, 128, 128]);
});

test('a failed export is shown in the dialog and nothing is saved', async () => {
  stubCanvasAndImages({ failExport: true });
  const { onSave } = renderDialog();

  const done = await screen.findByRole('button', { name: 'Готово' });
  await vi.waitFor(() => expect(done).toHaveProperty('disabled', false));
  await userEvent.click(done);

  expect((await screen.findByRole('alert')).textContent).toBe('Не удалось подготовить изображение');
  expect(onSave).not.toHaveBeenCalled();
});

test('cancel and Escape close without saving', async () => {
  stubCanvasAndImages();
  const { onSave, onClose } = renderDialog();
  await userEvent.click(await screen.findByRole('button', { name: 'Отмена' }));
  await userEvent.keyboard('{Escape}');
  expect(onClose).toHaveBeenCalledTimes(2);
  expect(onSave).not.toHaveBeenCalled();
});
