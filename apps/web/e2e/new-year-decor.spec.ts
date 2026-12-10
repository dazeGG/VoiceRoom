import { expect, test } from '@playwright/test';
import { boxOf, chatRow, incomingFriendRequestIds, registerViaApi, seedFriendChat, uniqueLogin } from './helpers';

test('seasonal home headers meet at the sidebar and the signed-out landing shows motion-aware decor', async ({
  page
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/app?newyear=1');
  await expect(page.locator('.landing__container .ui-mascot-icon__hat')).toBeVisible();
  await expect(page.locator('.landing__snow .ui-snowfall__flake').first()).toHaveCSS('animation-name', 'none');
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', '/voiceroom-icon-festive.svg');

  await registerViaApi(page.context().request, uniqueLogin('festivehead'));
  await page.reload();
  const sidebar = page.locator('#lobby-sidebar > .ui-garland');
  const home = page.locator('.voice-home > .ui-garland');
  const nav = page.locator('#lobby-sidebar .sidebar__scroll');
  const content = page.locator('.voice-home__content');
  const splitter = page.getByRole('separator', { name: 'Ширина боковой панели' });
  await expect(sidebar).toBeVisible();
  const initialWidth = (await boxOf(sidebar)).width;
  await splitter.press('End');
  const side = await boxOf(sidebar);
  const main = await boxOf(home);
  expect(side.width).toBeGreaterThan(initialWidth);
  expect(side.x + side.width).toBeCloseTo(main.x, 0);
  expect(side.y).toBeCloseTo(main.y, 0);
  expect((await boxOf(nav)).y).toBeGreaterThanOrEqual(side.y + side.height);
  expect((await boxOf(content)).y).toBeGreaterThanOrEqual(main.y + main.height);

  await splitter.press('Home');
  await expect(page.getByRole('button', { name: 'Развернуть боковую панель' })).toBeFocused();
  await expect(page.locator('.sidebar-rail .ui-mascot-icon__hat')).toBeVisible();
  const railGarland = await boxOf(page.locator('.sidebar-rail > .ui-garland'));
  const friends = await boxOf(page.locator('.sidebar-rail').getByRole('button', { name: 'Друзья', exact: true }));
  expect(friends.y).toBeGreaterThanOrEqual(railGarland.y + railGarland.height);
});

test('only ten consecutive quick App presses reveal a persistent promo entry', async ({ page }) => {
  await registerViaApi(page.context().request, uniqueLogin('promonav'));
  await page.goto('/app');
  const openSettings = page.getByRole('button', { name: 'Открыть настройки', exact: true });
  const settings = page.getByRole('dialog', { name: 'Настройки', exact: true });
  const app = settings.getByRole('button', { name: 'Приложение', exact: true });
  const promo = settings.getByRole('button', { name: 'Промокод', exact: true });
  const promoDialog = page.getByRole('dialog', { name: 'Промокод', exact: true });
  const pressApp = async (count: number) => {
    for (let index = 0; index < count; index += 1) await app.click();
  };

  await openSettings.click();
  await pressApp(1);
  await expect(app).toHaveAttribute('aria-current', 'page');
  await expect(settings.getByText(/^Сборка /)).toHaveCount(0);
  await pressApp(8);
  await expect(promo).toHaveCount(0);
  await app.click({ delay: 3100 });
  await expect(promo).toHaveCount(0);

  await settings.getByRole('button', { name: 'Профиль', exact: true }).click();
  await pressApp(9);
  await expect(promo).toHaveCount(0);
  await pressApp(1);
  await expect(promo).toBeVisible();
  await expect(promoDialog).toHaveCount(0);

  await page.reload();
  await openSettings.click();
  await expect(promo).toBeVisible();
  await promo.click();
  await expect(promoDialog).toBeVisible();
});

test('a chat garland stops at the profile panel and stays out of the profile sheet', async ({
  browser,
  baseURL,
  page
}) => {
  const viewer = uniqueLogin('decorviewer');
  const peer = uniqueLogin('decorpeer');
  await registerViaApi(page.context().request, viewer);
  const peerContext = await browser.newContext(baseURL ? { baseURL } : {});
  try {
    const peerPage = await peerContext.newPage();
    await registerViaApi(peerContext.request, peer);
    expect((await peerContext.request.post('/api/friends/requests', { data: { login: viewer } })).ok()).toBe(true);
    const [requestId] = await incomingFriendRequestIds(page);
    expect(requestId).toBeTruthy();
    expect((await page.context().request.post(`/api/friends/requests/${requestId}/accept`, { data: {} })).ok()).toBe(
      true
    );
    await seedFriendChat(peerPage, viewer);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/app?newyear=1');
    await chatRow(page, peer).click();
    await page.getByRole('button', { name: 'Профиль', exact: true }).click();
    const profile = page.getByRole('complementary', { name: `Профиль ${peer}` });
    const garland = page.locator('.dm-view__col > .ui-garland');
    await expect(profile).toBeVisible();
    await expect(garland).toBeVisible();
    const wire = await boxOf(garland);
    const banner = await boxOf(profile.locator('.dm-profile__cover'));
    expect(wire.x + wire.width).toBeLessThanOrEqual(banner.x);
    await expect(profile.locator('.ui-garland')).toHaveCount(0);
    await profile.getByRole('button', { name: 'Закрыть', exact: true }).click();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Профиль', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: `Профиль ${peer}` });
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('.ui-garland')).toHaveCount(0);
  } finally {
    await peerContext.close();
  }
});
