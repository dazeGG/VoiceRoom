import { expect, test } from '@playwright/test';
import { Me } from '@voiceroom/shared/contracts/account';
import { defined, parse } from '../test/helpers/assert';
import { boxOf, registerViaUi, uniqueLogin } from './helpers';

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAARUlEQVRYhe3XsREAMAhC0YzIOIzoVmaLpHmFvXcifE4z+3OOBeoEIcLxhsuIyoojjEYcLyApJAsoHVi+iklVsyin81wHF4vcPJcf4sTZAAAAAElFTkSuQmCC';

test('image attachments support picker, removal, drag-and-drop, paste, and sending', async ({ page }) => {
  const login = uniqueLogin('paste');
  await registerViaUi(page, login);
  const { user } = parse(Me, await (await page.request.get('/api/auth/me')).json());
  const { chatFiles } = defined(user, 'registered user');
  const dropLabel = chatFiles ? 'Перетащите файлы сюда' : 'Перетащите фото сюда';

  await page.getByRole('button', { name: 'Создать комнату' }).click();
  const dialog = page.getByRole('dialog', { name: 'Новая комната' });
  await dialog.getByPlaceholder('Название комнаты').fill(`Paste ${login}`);
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/api/rooms') && response.request().method() === 'POST'),
    dialog.getByRole('button', { name: 'Создать комнату' }).click()
  ]);
  await expect(page.locator('body')).toHaveClass(/\bscreen--room\b/, { timeout: 20_000 });

  await page.getByRole('button', { name: 'Чат', exact: true }).click();
  const input = page.locator('.room-chat-composer__input');
  await expect(input).toBeVisible();
  const addButton = page.getByRole('button', { name: 'Добавить вложение' });
  await expect(addButton).toBeVisible();
  const composeField = page.locator('.attachment-compose');
  await expect(composeField).toBeVisible();
  await expect(composeField.locator('.attachment-compose__controls')).toBeVisible();
  const [fieldBox, addBox] = await Promise.all([boxOf(composeField), boxOf(addButton)]);
  expect(addBox.x).toBeGreaterThanOrEqual(fieldBox.x);
  expect(addBox.x + addBox.width).toBeLessThanOrEqual(fieldBox.x + fieldBox.width);

  await input.focus();
  await expect
    .poll(() => composeField.evaluate((element) => getComputedStyle(element).borderColor))
    .toBe('oklch(0.9 0.19 125 / 0.32)');

  await page.route('**/api/media/attachments/*/content', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 500));
    await route.continue();
  });

  const pickerUpload = page.waitForResponse(
    (response) =>
      /\/api\/media\/attachments\/[^/]+\/content$/.test(response.url()) && response.request().method() === 'PUT'
  );
  await addButton.click();
  const fileItem = page.getByRole('menuitem', { name: 'Прикрепить файл' });
  await expect(fileItem).toHaveCount(chatFiles ? 1 : 0);
  const fileChooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Загрузить фото' }).click();
  await (
    await fileChooser
  ).setFiles({
    name: 'picker.png',
    mimeType: 'image/png',
    buffer: Buffer.from(PNG_BASE64, 'base64')
  });
  await expect(page.locator('.attachment-composer__draft img')).toBeVisible();
  await expect(composeField.locator('.attachment-composer__draft')).toBeVisible();
  const [thumbnailBox, composeBox] = await Promise.all([
    boxOf(page.locator('.attachment-composer__draft')),
    boxOf(composeField)
  ]);
  expect(thumbnailBox.x - composeBox.x).toBeGreaterThanOrEqual(8);
  expect(thumbnailBox.x - composeBox.x).toBeLessThanOrEqual(20);
  await expect(page.locator('.attachment-composer__loading')).toBeVisible();
  expect((await pickerUpload).ok()).toBe(true);
  await expect(page.locator('.attachment-composer__draft')).toHaveClass(/\battachment-composer__draft--ready\b/, {
    timeout: 30_000
  });

  const thumbnail = page.locator('.attachment-composer__draft');
  await thumbnail.hover();
  const removeButton = page.getByRole('button', { name: 'Удалить изображение 1' });
  await expect(removeButton).toBeVisible();
  const deleteResponse = page.waitForResponse(
    (response) => /\/api\/media\/attachments\/[^/]+$/.test(response.url()) && response.request().method() === 'DELETE'
  );
  await removeButton.click();
  expect((await deleteResponse).ok()).toBe(true);
  await expect(thumbnail).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Переместить раньше' })).toHaveCount(0);
  await expect(page.getByText('Удалить', { exact: true })).toHaveCount(0);

  await input.fill('Первая строка\nВторая строка\nТретья строка');
  await input.dispatchEvent('input');
  const [multilineInputBox, multilineAddBox] = await Promise.all([boxOf(input), boxOf(addButton)]);
  expect(multilineAddBox.y).toBeLessThan(multilineInputBox.y + multilineInputBox.height / 2);
  await input.fill('');
  await input.dispatchEvent('input');

  const slotResponse = page.waitForResponse(
    (response) => response.url().endsWith('/api/media/attachments') && response.request().method() === 'POST'
  );
  const uploadResponse = page.waitForResponse(
    (response) =>
      /\/api\/media\/attachments\/[^/]+\/content$/.test(response.url()) && response.request().method() === 'PUT'
  );

  const chat = page.getByRole('complementary', { name: 'Панель комнаты' });
  const droppedTransfer = await page.evaluateHandle((encoded) => {
    const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }));
    return transfer;
  }, PNG_BASE64);
  await chat.evaluate((element, transfer) => {
    element.dispatchEvent(
      new DragEvent('dragenter', {
        bubbles: true,
        cancelable: true,
        dataTransfer: transfer
      })
    );
  }, droppedTransfer);
  await expect(page.getByText(dropLabel)).toBeVisible();
  await chat.evaluate((element, transfer) => {
    element.dispatchEvent(
      new DragEvent('drop', {
        bubbles: true,
        cancelable: true,
        dataTransfer: transfer
      })
    );
  }, droppedTransfer);
  await expect(page.getByText(dropLabel)).toHaveCount(0);

  const slot = await slotResponse;
  const upload = await uploadResponse;
  expect(slot.ok(), await slot.text()).toBe(true);
  expect(upload.ok(), await upload.text()).toBe(true);
  await expect(page.locator('.attachment-composer__draft')).toHaveClass(/\battachment-composer__draft--ready\b/, {
    timeout: 30_000
  });

  await input.press('Enter');
  await expect(page.locator('.attachment-mosaic img').last()).toBeVisible({ timeout: 30_000 });

  const pasteSlot = page.waitForResponse(
    (response) => response.url().endsWith('/api/media/attachments') && response.request().method() === 'POST'
  );
  await input.evaluate((element, encoded) => {
    const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], 'clipboard.png', { type: 'image/png' }));
    element.dispatchEvent(
      new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: transfer
      })
    );
  }, PNG_BASE64);
  expect((await pasteSlot).ok()).toBe(true);
  await expect(page.locator('.attachment-composer__draft')).toBeVisible();
});
