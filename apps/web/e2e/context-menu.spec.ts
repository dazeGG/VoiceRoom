import { expect, test } from '@playwright/test';
import { Me } from '@voiceroom/shared/contracts/account';
import { defined, parse } from '../test/helpers/assert';
import {
  boxOf,
  chatRow,
  createPermanentRoom,
  incomingFriendRequestIds,
  registerViaUi,
  seedFriendChat,
  uniqueLogin
} from './helpers';

test('room context menu supports pointer, keyboard navigation, focus restore, and viewport edges', async ({ page }) => {
  const login = uniqueLogin('context');
  const roomName = `Контекст ${login}`;

  await registerViaUi(page, login);
  await createPermanentRoom(page, roomName);

  const card = page.locator('.voice-home__card', { hasText: roomName }).first();
  const menu = page.getByRole('menu', { name: `Меню комнаты ${roomName}` });
  const items = menu.getByRole('menuitem');

  await card.click({ button: 'right' });
  await expect(menu).toBeVisible();
  await expect(items.first()).toBeFocused();
  await expect(menu.getByRole('menuitem', { name: 'Выключить уведомления' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Настройки комнаты' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Удалить из списка' })).toHaveCount(0);

  await page.keyboard.press('ArrowDown');
  await expect(items.nth(1)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(card).toBeFocused();

  await card.focus();
  await page.keyboard.press('Shift+F10');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  // The menu stays mounted while it leaves, so the next open would match two.
  await expect(menu).toBeHidden();

  // locator.dispatchEvent('contextmenu') builds a plain Event without coordinates.
  const openAtCorner = (clientX = 4, clientY = 4) =>
    card.evaluate(
      (element, point) =>
        element.dispatchEvent(
          new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, buttons: 2, ...point })
        ),
      { clientX, clientY }
    );
  await page.setViewportSize({ width: 360, height: 240 });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  // A visible panel can still be translating into place. Verify the final
  // collision padding at all four edges, not a frame of the entrance animation.
  const withinViewport = () =>
    expect
      .poll(async () => {
        const box = await boxOf(menu);
        return Math.min(box.x, box.y, 360 - box.x - box.width, 240 - box.y - box.height);
      })
      .toBeGreaterThanOrEqual(8);
  await openAtCorner();
  await expect(menu).toBeVisible();
  await withinViewport();

  // The far corner keeps the same margins.
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await openAtCorner(356, 236);
  await expect(menu).toBeVisible();
  await withinViewport();

  await page.setViewportSize({ width: 360, height: 120 });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  // Resize closes the open menu. Wait until it is gone before measuring the next one.
  await expect(menu).toBeHidden();
  await openAtCorner();
  await menu.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    element.dispatchEvent(new Event('scroll'));
  });
  await expect(menu).toBeVisible();
});

test('friend rows open an actions menu with a context click or keyboard and open DMs with a left click', async ({
  browser,
  page,
  baseURL
}) => {
  const firstLogin = uniqueLogin('friendone');
  const secondLogin = uniqueLogin('friendtwo');

  await registerViaUi(page, firstLogin);

  const secondContext = await browser.newContext(baseURL ? { baseURL } : {});
  const secondPage = await secondContext.newPage();
  try {
    await registerViaUi(secondPage, secondLogin);

    const requestResponse = await secondContext.request.post('/api/friends/requests', {
      data: { login: firstLogin }
    });
    expect(requestResponse.ok()).toBe(true);

    const [requestId] = await incomingFriendRequestIds(page);
    expect(requestId).toBeTruthy();

    const acceptResponse = await page.context().request.post(`/api/friends/requests/${requestId}/accept`, {
      data: {}
    });
    expect(acceptResponse.ok()).toBe(true);

    await seedFriendChat(secondPage, firstLogin);
    await page.reload();
    const friendRow = chatRow(page, secondLogin);
    await expect(friendRow).toBeVisible();

    const profile = page.getByRole('dialog', { name: `Профиль ${secondLogin}` });
    const menu = page.getByRole('menu', { name: `Действия для ${secondLogin}` });
    await friendRow.click({ button: 'right' });
    await expect(menu.getByRole('menuitem').first()).toBeFocused();
    await expect(menu.getByRole('menuitem', { name: 'Отметить прочитанным' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Удалить переписку' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Удалить из друзей' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Выключить уведомления' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Заблокировать' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(friendRow).toBeFocused();

    await friendRow.press('Shift+F10');
    await menu.getByRole('menuitem', { name: 'Профиль' }).click();
    await expect(profile).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(profile).toBeHidden();
    await friendRow.click({ button: 'right' });
    const muted = page.waitForResponse(
      (response) =>
        response.request().method() === 'PUT' && /\/api\/notifications\/dm\/[^/]+\/mute$/.test(response.url())
    );
    await menu.getByRole('menuitem', { name: 'Выключить уведомления' }).click();
    expect((await muted).ok()).toBe(true);
    await expect(menu).toBeHidden();
    await friendRow.click({ button: 'right' });
    await expect(menu.getByRole('menuitem', { name: 'Включить уведомления' })).toBeVisible();
    await menu.getByRole('menuitem', { name: 'Заблокировать' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Заблокировать пользователя?' });
    await expect(confirm.getByRole('button', { name: 'Отмена' })).toBeFocused();
    const deleteOnBlock = confirm.getByRole('checkbox', { name: 'Удалить переписку' });
    await expect(deleteOnBlock).not.toBeChecked();
    await deleteOnBlock.check();
    await expect(confirm.getByRole('button', { name: 'Заблокировать и удалить' })).toBeVisible();
    await confirm.getByRole('button', { name: 'Отмена' }).click();
    await expect(confirm).toBeHidden();
    await friendRow.click();
    await expect(page.getByPlaceholder('Написать сообщение…')).toBeVisible();

    const separator = page.getByRole('separator', { name: 'Ширина боковой панели' });
    const restingColor = await separator.evaluate((element) => getComputedStyle(element, '::after').backgroundColor);
    await separator.hover();
    const hoveredColor = await separator.evaluate((element) => getComputedStyle(element, '::after').backgroundColor);
    expect(hoveredColor).not.toBe(restingColor);
    await separator.focus();
    await expect(separator).toHaveCSS('outline-style', 'none');

    await page.getByRole('button', { name: 'Свернуть боковую панель' }).click();
    await expect(separator).toBeHidden();
    await page.locator('.sidebar-rail__brand').hover({ force: true });
    await expect(page.locator('#lobby-sidebar')).toHaveCSS('opacity', '1');
    await friendRow.click({ button: 'right' });
    await expect(menu).toBeVisible();
    await expect(separator).toBeHidden();
    await menu.hover();
    await expect(friendRow).toBeVisible();
    await menu.getByRole('menuitem', { name: 'Отметить непрочитанным' }).click();
    await expect(menu).toBeHidden();
    await expect(friendRow).toBeHidden();

    await page.locator('.sidebar-rail').hover({ force: true, position: { x: 24, y: 28 } });
    await expect(page.locator('#lobby-sidebar')).toHaveCSS('opacity', '1');
    await friendRow.click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Заблокировать' }).click();
    const blocked = page.waitForResponse(
      (response) => response.request().method() === 'PUT' && /\/api\/blocks\/[^/]+$/.test(response.url())
    );
    await confirm.getByRole('button', { name: 'Заблокировать', exact: true }).click();
    expect((await blocked).ok()).toBe(true);
    await expect(friendRow).toHaveCount(0);
  } finally {
    await secondContext.close();
  }
});

test('a stranger can open a chat and see privacy changes in search and the conversation', async ({
  browser,
  page,
  baseURL
}) => {
  const alice = uniqueLogin('alice');
  const bob = uniqueLogin('bob');
  await registerViaUi(page, alice);
  const second = await browser.newContext(baseURL ? { baseURL } : {});
  try {
    const secondPage = await second.newPage();
    await registerViaUi(secondPage, bob);
    const requester = page.context().request;
    const peerResponse = await second.request.get('/api/auth/me');
    expect(peerResponse.ok()).toBe(true);
    const peer = defined(parse(Me, await peerResponse.json()).user, 'Bob has a session');
    expect(peer.login).toBe(bob);

    const search = async () => {
      await page.getByRole('region', { name: 'Чаты', exact: true }).getByLabel('Новый чат', { exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Новый чат' });
      await dialog.getByRole('searchbox', { name: 'Логин или имя' }).fill(bob);
      return dialog.getByRole('button', { name: new RegExp(bob) });
    };
    await (await search()).click();
    await expect(page.getByText(`${bob} не в ваших друзьях`)).toBeVisible();
    const composer = page.getByPlaceholder('Написать сообщение…');
    await expect(composer).toBeVisible();
    expect((await requester.post(`/api/dm/${peer.id}`, { data: { text: 'Hello' } })).ok()).toBe(true);
    const row = chatRow(page, bob);
    await expect(row).toBeVisible();
    await row.click({ button: 'right' });
    const menu = page.getByRole('menu', { name: `Действия для ${bob}` });
    await expect(menu.getByRole('menuitem', { name: 'Добавить в друзья' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Удалить переписку' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Позвонить' })).toHaveCount(0);
    await page.keyboard.press('Escape');

    await secondPage.getByRole('button', { name: 'Открыть настройки' }).click();
    await secondPage.getByRole('button', { name: 'Конфиденциальность' }).click();
    const save = secondPage.waitForResponse(
      (response) => response.request().method() === 'PUT' && response.url().endsWith('/api/privacy')
    );
    await secondPage
      .getByRole('radiogroup', { name: 'Писать мне' })
      .getByRole('radio', { name: 'Только друзья' })
      .click();
    expect((await save).ok()).toBe(true);
    await secondPage.setViewportSize({ width: 390, height: 844 });
    const settings = secondPage.getByRole('dialog', { name: 'Настройки' });
    const tabs = await boxOf(settings.locator('.settings__nav-main'));
    const legal = await boxOf(settings.getByRole('navigation', { name: 'Правовая информация' }));
    const logout = await boxOf(settings.getByRole('button', { name: /^Выйти/ }));
    expect(tabs.y + tabs.height).toBeLessThanOrEqual(legal.y);
    expect(legal.x + legal.width).toBeLessThanOrEqual(logout.x);

    await page.reload();
    await row.click();
    const reason = `@${bob} принимает сообщения только от друзей`;
    await expect(page.getByText(reason)).toBeVisible();
    await expect(composer).toHaveCount(0);
    await expect(page.getByText('Hello', { exact: true }).last()).toBeVisible();
    const refused = await search();
    await expect(refused).toBeDisabled();
    await expect(refused.getByText(reason)).toBeVisible();
    await page.keyboard.press('Escape');

    const peerRow = chatRow(secondPage, alice);
    // The compact layout starts with the chats sidebar collapsed; the chat row
    // is clicked in the desktop layout.
    await secondPage.setViewportSize({ width: 1280, height: 720 });
    await secondPage.reload();
    await peerRow.click();
    await expect(secondPage.getByText('Hello', { exact: true }).last()).toBeVisible();
    // The chat header has no menu; deleting the conversation lives in the profile.
    await page.getByRole('button', { name: 'Профиль', exact: true }).click();
    await page.getByRole('button', { name: 'Удалить переписку', exact: true }).click();
    const deletion = page.getByRole('alertdialog', { name: 'Удалить переписку?' });
    await expect(deletion).toContainText(`Все сообщения и файлы исчезнут у вас и у @${bob}.`);
    const erased = page.waitForResponse(
      (response) => response.request().method() === 'DELETE' && response.url().endsWith(`/api/dm/${peer.id}`)
    );
    await deletion.getByRole('button', { name: 'Удалить', exact: true }).click();
    expect((await erased).status()).toBe(204);
    await expect(row).toHaveCount(0);
    await expect(peerRow).toHaveCount(0);
    await expect(secondPage.getByText('Hello', { exact: true })).toHaveCount(0);
  } finally {
    await second.close();
  }
});

test('bookmarked room menu can remove the room from the list but cannot open owner settings', async ({
  browser,
  page,
  baseURL
}) => {
  const ownerLogin = uniqueLogin('roomowner');
  const memberLogin = uniqueLogin('roommember');
  await registerViaUi(page, ownerLogin);
  const roomName = `Shared ${ownerLogin}`;
  const roomId = await createPermanentRoom(page, roomName);

  const memberContext = await browser.newContext(baseURL ? { baseURL } : {});
  const member = await memberContext.newPage();
  try {
    await registerViaUi(member, memberLogin);
    const added = await memberContext.request.post('/api/auth/rooms', { data: { code: roomId } });
    expect(added.ok()).toBe(true);
    await member.reload();

    const card = member.locator('.voice-home__card', { hasText: roomName }).first();
    await expect(card).toBeVisible();
    await card.click({ button: 'right' });
    const menu = member.getByRole('menu', { name: `Меню комнаты ${roomName}` });
    await expect(menu.getByRole('menuitem', { name: 'Удалить из списка' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Настройки комнаты' })).toHaveCount(0);
    await menu.getByRole('menuitem', { name: 'Удалить из списка' }).click();
    await expect(card).toHaveCount(0);
  } finally {
    await memberContext.close();
  }
});
