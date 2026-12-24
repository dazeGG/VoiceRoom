import { expect, test, type Page } from '@playwright/test';
import { createPermanentRoom, enterRoom, registerViaUi, uniqueLogin } from './helpers';

const connected = (page: Page) =>
  expect(page.locator('.room-topbar__status--connected')).toContainText('Голос подключен', { timeout: 20_000 });

test('the same account in a second tab moves the call there, and back on request', async ({ browser }) => {
  const context = await browser.newContext();
  const observerContext = await browser.newContext();
  try {
    const login = uniqueLogin('twotabs');
    const first = await context.newPage();
    await registerViaUi(first, login);
    const roomId = await createPermanentRoom(first, 'Two tabs');
    await enterRoom(first, roomId);
    await connected(first);

    const observer = await observerContext.newPage();
    await registerViaUi(observer, uniqueLogin('observer'));
    await enterRoom(observer, roomId);
    await connected(observer);
    const tiles = observer.locator('.participant').filter({ hasText: login });
    await expect(tiles).toHaveCount(1);

    const second = await context.newPage();
    await enterRoom(second, roomId);
    await connected(second);
    await expect(first.getByRole('heading', { name: 'Звонок открыт в другом месте' })).toBeVisible();
    await expect(tiles).toHaveCount(1);

    await first.getByRole('button', { name: 'Продолжить здесь' }).click();
    await connected(first);
    await expect(second.getByRole('heading', { name: 'Звонок открыт в другом месте' })).toBeVisible();
    await expect(tiles).toHaveCount(1);
  } finally {
    await context.close();
    await observerContext.close();
  }
});
