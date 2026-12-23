import { expect, test, type Page } from '@playwright/test';
import { befriend } from './friend-call-helpers';
import { openFriendChat, registerViaUi, uniqueLogin } from './helpers';

// The accent, background and radius of this code: the reference vector of the code format.
const CODE = 'VR-21K5W-ZYF6T-78J48';
const ACCENT = '#ff9e6d';

async function openAppearance(page: Page) {
  await page.getByRole('button', { name: 'Открыть настройки' }).click();
  const settings = page.getByRole('dialog', { name: 'Настройки' });
  await settings.getByRole('button', { name: 'Внешний вид', exact: true }).click();
  await expect(settings.getByRole('radiogroup', { name: 'Цветовая тема' })).toBeVisible();
  return settings;
}

const accentOf = (page: Page) => expect(page.locator('html'));

const readAccent = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--vr-accent'));

test('a theme added in settings stays after a reload', async ({ page }) => {
  await registerViaUi(page, uniqueLogin('theme'));
  const settings = await openAppearance(page);
  await settings.getByRole('button', { name: 'Добавить', exact: true }).click();
  await settings.getByRole('textbox', { name: 'Код темы' }).fill(CODE);
  await settings.getByRole('button', { name: 'Применить код' }).click();
  await settings.getByRole('textbox', { name: 'Название темы' }).fill('Закат');
  await settings.getByRole('button', { name: 'Добавить', exact: true }).click();
  await expect(settings.getByRole('radio', { name: 'Закат' })).toBeChecked();

  await page.reload();
  await accentOf(page).toHaveCSS('--vr-accent', ACCENT);
  const reopened = await openAppearance(page);
  await expect(reopened.getByRole('radio', { name: 'Закат' })).toBeChecked();
  await expect(reopened.getByRole('region', { name: 'Выбранная тема' })).toContainText(CODE);
});

test('a code from a chat is compared, applied and taken back', async ({ browser, page }) => {
  const friendContext = await browser.newContext();
  try {
    const friend = await friendContext.newPage();
    const { callerName, recipientName } = await befriend(page, friend);

    await openFriendChat(page, recipientName);
    const composer = page.getByRole('textbox', { name: /сообщение/i });
    await composer.fill(CODE);
    await composer.press('Enter');
    await expect(page.getByRole('article', { name: 'Ваша тема' })).toContainText(CODE);

    await openFriendChat(friend, callerName);
    const card = friend.getByRole('article', { name: `Тема: ${callerName}` });
    await expect(card.getByRole('button', { name: 'Примерить' })).toBeVisible();
    const standardAccent = await readAccent(friend);
    await card.getByRole('button', { name: 'Примерить' }).click();

    const compare = friend.getByRole('dialog', { name: 'Применить тему?' });
    await expect(compare).toContainText('Было: Graphite Volt');
    await expect(compare).toContainText(`Станет: Тема: ${callerName}`);
    const slider = compare.getByRole('slider', { name: 'Граница между старой и новой темой' });
    const before = await slider.getAttribute('aria-valuenow');
    await slider.press('ArrowRight');
    await expect(slider).not.toHaveAttribute('aria-valuenow', before ?? '');
    await compare.getByRole('button', { name: 'Применить', exact: true }).click();

    await accentOf(friend).toHaveCSS('--vr-accent', ACCENT);
    await expect(card).toContainText('Включена');
    await friend.getByRole('button', { name: 'Вернуть прежнюю' }).click();
    await expect.poll(() => readAccent(friend)).toBe(standardAccent);
    await expect(card.getByRole('button', { name: 'Примерить' })).toBeVisible();
  } finally {
    await friendContext.close();
  }
});

test('custom CSS is applied, and safe mode brings the standard look back', async ({ page }) => {
  await registerViaUi(page, uniqueLogin('css'));
  const settings = await openAppearance(page);
  await settings.getByRole('button', { name: 'Добавить', exact: true }).click();
  await settings.getByRole('button', { name: 'Свой CSS' }).click();
  await settings.getByRole('textbox', { name: 'Свой CSS' }).fill('[data-vr-part="sidebar"] { display: none; }');

  // The draft is live, and the settings stay out of the reach of the CSS.
  const sidebar = page.locator('[data-vr-part="sidebar"]');
  await expect(sidebar).toBeHidden();
  await settings.getByRole('button', { name: 'Добавить', exact: true }).click();
  await expect(settings.getByRole('radio', { name: 'Моя тема' })).toBeChecked();

  await page.reload();
  await expect(sidebar).toBeHidden();

  await page.goto('/app?safe=1');
  await expect(sidebar).toBeVisible();
  await expect(page.getByText('Своя тема отключена до следующего запуска', { exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.has('safe')).toBe(false);
  await page.reload();
  await expect(sidebar).toBeVisible();

  await page.keyboard.press('Control+Alt+Shift+T');
  await expect(sidebar).toBeHidden();
});
