import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import {
  createPermanentRoom,
  dismissHatPromo,
  incomingFriendRequestIds,
  openFriendChat,
  registerViaUi,
  uniqueLogin
} from './helpers';

async function registerFriend(
  browser: Browser,
  baseURL: string | undefined,
  prefix: string
): Promise<{ login: string; context: BrowserContext }> {
  const login = uniqueLogin(prefix);
  const context = await browser.newContext(baseURL ? { baseURL } : {});
  await registerViaUi(await context.newPage(), login);
  return { login, context };
}

async function acceptIncomingRequests(page: Page): Promise<void> {
  const ids = await incomingFriendRequestIds(page);
  expect(ids.length).toBeGreaterThan(0);
  for (const id of ids) {
    const accepted = await page.context().request.post(`/api/friends/requests/${id}/accept`, { data: {} });
    expect(accepted.ok()).toBe(true);
  }
}

test('unsent direct message text stays with its own thread across switches and page loads', async ({
  browser,
  page,
  baseURL
}) => {
  const selfLogin = uniqueLogin('draftself');
  await registerViaUi(page, selfLogin);
  const grace = await registerFriend(browser, baseURL, 'draftgrace');
  const linus = await registerFriend(browser, baseURL, 'draftlinus');
  try {
    for (const friend of [grace, linus]) {
      const request = await friend.context.request.post('/api/friends/requests', { data: { login: selfLogin } });
      expect(request.ok()).toBe(true);
    }
    await acceptIncomingRequests(page);
    await page.goto('/app');

    const composer = page.getByPlaceholder('Написать сообщение…');
    const openThread = async (login: string) => {
      await openFriendChat(page, login);
      await expect(composer).toBeVisible();
    };

    await openThread(grace.login);
    await composer.fill('черновик для Грейс');
    await openThread(linus.login);
    await expect(composer).toHaveText('');
    await composer.fill('черновик для Линуса');
    await openThread(grace.login);
    await expect(composer).toHaveText('черновик для Грейс');

    await page.goto('/app');
    await openThread(linus.login);
    await expect(composer).toHaveText('черновик для Линуса');

    // Sending ends that draft; the other thread keeps its own.
    await composer.press('Enter');
    await expect(
      page.locator('.message-bubble--dm[data-message-id]', { hasText: 'черновик для Линуса' }).last()
    ).toBeVisible();
    await expect(composer).toHaveText('');
    await page.goto('/app');
    await openThread(linus.login);
    await expect(composer).toHaveText('');
    await openThread(grace.login);
    await expect(composer).toHaveText('черновик для Грейс');
  } finally {
    await grace.context.close();
    await linus.context.close();
  }
});

test('unsent room chat text survives leaving the page and is gone once sent', async ({ page }) => {
  const login = uniqueLogin('draftroom');
  await registerViaUi(page, login);
  const roomName = `Drafts ${login}`;
  await createPermanentRoom(page, roomName);

  const composer = page.getByPlaceholder('Написать в комнату…');
  const openRoomChat = async () => {
    await page.locator('.voice-home__card', { hasText: roomName }).first().click();
    await page.getByRole('button', { name: 'Чат', exact: true }).first().click();
    await expect(composer).toBeVisible({ timeout: 20_000 });
  };

  await openRoomChat();
  await composer.fill('недописанное сообщение');
  await page.goto('/app');
  await openRoomChat();
  await expect(composer).toHaveText('недописанное сообщение');

  await composer.press('Enter');
  await expect(
    page.locator('.message-bubble[data-message-id]', { hasText: 'недописанное сообщение' }).last()
  ).toBeVisible();
  await page.goto('/app');
  await openRoomChat();
  await expect(composer).toHaveText('');
});

test('support opens from the sidebar before the first message', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await registerViaUi(page, uniqueLogin('support'));
  await dismissHatPromo(page);
  await page.goto('/app');
  await expect(page.getByRole('heading', { name: 'Как вам VoiceRoom?' })).toBeVisible();
  await page.getByRole('button', { name: 'Написать разработчику' }).click();
  await expect(page.getByText('Расскажите, что думаете')).toBeVisible();
  await expect(page.getByText('Отвечает разработчик', { exact: true })).toBeVisible();
  await expect(page.getByPlaceholder('Напишите, что улучшить или что работает не так…')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Подробнее' })).toHaveAttribute(
    'href',
    'https://docs.voiceroom.ru/account/support/'
  );

  await page.getByRole('button', { name: 'Свернуть боковую панель' }).click();
  await expect(page.getByRole('button', { name: 'Написать разработчику' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'VoiceRoom', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Написать разработчику' }).click();
  await expect(page.getByText('Расскажите, что думаете')).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText('Расскажите, что думаете')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Подробнее' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
