import { devices, expect, test } from '@playwright/test';
import { RoomCreated } from '@voiceroom/shared/contracts/rooms';
import { parse } from '../test/helpers/assert';
import { boxOf, chatRow, incomingFriendRequestIds, registerViaApi, seedFriendChat, uniqueLogin } from './helpers';

const inSeason = new Date(2026, 11, 20, 12);

test('seasonal home headers meet at the sidebar and the signed-out landing shows motion-aware decor', async ({
  page
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(inSeason);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/app?newyear=1');
  await expect(page.locator('.landing__container .ui-mascot-icon__hat')).toBeVisible();
  await expect(page.locator('.landing__snow .ui-snowfall__flake').first()).toHaveCSS('animation-name', 'none');
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', '/voiceroom-icon-festive.svg');

  await page.evaluate(() => localStorage.removeItem('voiceroom.eventSeen.new-year-2027'));
  await registerViaApi(page.context().request, uniqueLogin('festivehead'));
  await page.reload();
  const announcement = page.getByRole('dialog', { name: 'Новый 2027 год в VoiceRoom' });
  await expect(announcement).toBeVisible();
  await announcement.getByRole('button', { name: 'Понятно' }).click();
  await expect(announcement).toBeHidden();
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
  const collapse = await boxOf(page.getByRole('button', { name: 'Свернуть боковую панель' }));
  const brand = await boxOf(page.locator('#lobby-sidebar .sidebar__head'));
  const createRoom = await boxOf(page.getByRole('button', { name: 'Создать комнату' }));
  const collapseCenter = collapse.y + collapse.height / 2;
  expect(collapseCenter).toBeCloseTo(brand.y + brand.height / 2, 0);
  expect(collapseCenter).toBeCloseTo(createRoom.y + createRoom.height / 2, 0);

  await page.getByRole('button', { name: 'Открыть настройки', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Настройки', exact: true });
  const hats = settings.getByRole('radiogroup', { name: 'Новогодняя шапка' });
  const note = settings.getByText('После 14 января в профиле останется только шапка с сердечком.');
  const gridBox = await boxOf(hats);
  expect((await boxOf(note)).y - gridBox.y - gridBox.height).toBeGreaterThanOrEqual(8);
  await page.keyboard.press('Escape');

  await splitter.press('Home');
  await expect(page.getByRole('button', { name: 'Развернуть боковую панель' })).toBeFocused();
  await expect(page.locator('.sidebar-rail .ui-mascot-icon__hat')).toBeVisible();
  const railGarland = await boxOf(page.locator('.sidebar-rail > .ui-garland'));
  const collapsedMain = await boxOf(home);
  expect(railGarland.x + railGarland.width).toBeCloseTo(collapsedMain.x, 1);
  expect(railGarland.y).toBeCloseTo(collapsedMain.y, 1);
  const friends = await boxOf(page.locator('.sidebar-rail').getByRole('button', { name: 'Друзья', exact: true }));
  expect(friends.y).toBeGreaterThanOrEqual(railGarland.y + railGarland.height);
  const expand = await boxOf(page.getByRole('button', { name: 'Развернуть боковую панель' }));
  const railBrand = await boxOf(page.locator('.sidebar-rail__brand'));
  expect(expand.y + expand.height / 2).toBeCloseTo(railBrand.y + railBrand.height / 2, 0);
});

for (const mobile of [false, true]) {
  test(`a guest can try on a hat from the centre of their ${mobile ? 'phone' : 'desktop'} tile`, async ({
    browser,
    page,
    baseURL
  }) => {
    const request = page.context().request;
    await registerViaApi(request, uniqueLogin('hattryon'));
    const room = await request.post('/api/rooms', { data: { isStatic: true, name: 'Примерка шапки' } });
    expect(room.ok()).toBe(true);
    const { roomId } = parse(RoomCreated, await room.json());
    const context = await browser.newContext({
      ...(mobile ? devices['Pixel 7'] : {}),
      ...(baseURL ? { baseURL } : {}),
      locale: 'ru-RU',
      viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }
    });
    try {
      if (mobile) {
        await context.addInitScript(() => {
          Object.defineProperty(Navigator.prototype, 'userAgentData', {
            configurable: true,
            get: () => ({ mobile: true, platform: 'Android' })
          });
        });
      }
      const guest = await context.newPage();
      await guest.clock.setFixedTime(inSeason);
      await guest.goto(`/r/${roomId}?newyear=1`);
      await guest.locator('#guestNameInput').fill('Гость');
      await guest.locator('#guestNameSubmitButton').click();
      await expect(guest.locator('.room-topbar__status--connected')).toBeAttached({ timeout: 30_000 });
      const tile = guest.locator(mobile ? '.mobile-call-tile--grid' : '.participant--local');
      const trigger = tile.getByRole('button', { name: 'Примерить шапку' });
      const avatar = await boxOf(tile.locator(mobile ? '.mobile-call-tile__avatar' : '.participant__ring'));
      const name = await boxOf(tile.locator(mobile ? '.mobile-call-tile__name' : '.participant__heading'));
      const offer = await boxOf(guest.getByRole('complementary', { name: 'Создать аккаунт' }));
      const button = await boxOf(trigger);
      expect(button.x + button.width / 2).toBeCloseTo(avatar.x + avatar.width / 2, 0);
      expect(button.y).toBeGreaterThan(avatar.y + avatar.height);
      expect(button.y + button.height).toBeLessThan(Math.min(name.y, offer.y));
      await expect(trigger).toHaveCSS('border-top-style', 'dashed');
      await trigger.click();
      const tryOn = guest.getByRole('dialog', { name: 'Примерить шапку' });
      await expect(tryOn).toBeVisible();
      await tryOn.getByRole('button', { name: 'Закрыть' }).click();
      await expect(tryOn).toBeHidden();
    } finally {
      await context.close();
    }
  });
}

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
    await page.clock.setFixedTime(inSeason);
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
    // The phone header is a new element, and Vue drops a click from the millisecond its listener was added in.
    // It may come at any moment after the resize, so the clock has to run.
    await page.clock.setSystemTime(inSeason);
    await page.getByRole('button', { name: 'Профиль', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: `Профиль ${peer}` });
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('.ui-garland')).toHaveCount(0);
  } finally {
    await peerContext.close();
  }
});
