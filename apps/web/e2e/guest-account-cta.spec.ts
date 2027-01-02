import { expect, test, type Browser, type Page } from '@playwright/test';
import { Me } from '@voiceroom/shared/contracts/account';
import { RoomList } from '@voiceroom/shared/contracts/rooms';
import { parse } from '../test/helpers/assert';
import {
  PASSWORD,
  boxOf,
  createPermanentRoom,
  dismissHatPromo,
  enterRoom,
  registerViaUi,
  uniqueLogin
} from './helpers';

const AVATAR_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAARUlEQVRYhe3XsREAMAhC0YzIOIzoVmaLpHmFvXcifE4z+3OOBeoEIcLxhsuIyoojjEYcLyApJAsoHVi+iklVsyin81wHF4vcPJcf4sTZAAAAAElFTkSuQmCC';

// From 31 December until 8:00 on 1 January the offer speaks of the hat of the night in other, longer words.
const ORDINARY_DAY = new Date(2026, 11, 20, 12);

async function joinAsGuest(
  browser: Browser,
  baseURL: string | undefined,
  roomId: string,
  preferredDockAutoHide = false,
  today?: Date
): Promise<Page> {
  const context = await browser.newContext(baseURL ? { baseURL } : {});
  const page = await context.newPage();
  // The clock has to run: with a fixed one Vue takes a click for older than its handler and drops it.
  if (today) await page.clock.install({ time: today });
  await page.addInitScript(
    (enabled) => localStorage.setItem('voiceroom.dockAutoHide', String(enabled)),
    preferredDockAutoHide
  );
  await page.goto(`/r/${roomId}`);
  // A fresh browser has no saved name, so the room always asks for one first.
  const nameInput = page.locator('#guestNameInput');
  await expect(nameInput).toBeVisible({ timeout: 20_000 });
  await nameInput.fill('Гость e2e');
  await page.locator('#guestNameSubmitButton').click();
  // The standalone room keeps the connection pill in the dock popover, so the
  // joined state is read from the pill's presence rather than its visibility.
  await expect(page.locator('.room-topbar__status--connected')).toBeAttached({ timeout: 30_000 });
  return page;
}

async function fillRegistration(page: Page, login: string): Promise<void> {
  const dialog = page.getByRole('dialog', { name: 'Создать аккаунт' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Логин').fill(login);
  await dialog.getByLabel('Пароль', { exact: true }).fill(PASSWORD);
  await dialog.getByLabel('Повторите пароль').fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Создать аккаунт', exact: true }).click();
}

test('guest dock settings are separate and the account offer moves with the stage', async ({
  browser,
  baseURL,
  page
}) => {
  await registerViaUi(page, uniqueLogin('settingshost'));
  const roomId = await createPermanentRoom(page, `Settings ${uniqueLogin('room')}`);
  const guest = await joinAsGuest(browser, baseURL, roomId, true, ORDINARY_DAY);
  const observer = await joinAsGuest(browser, baseURL, roomId);
  try {
    const offer = guest.getByRole('complementary', { name: 'Создать аккаунт' });
    await expect(offer).toBeVisible();
    await expect(guest.getByRole('button', { name: 'Как вам VoiceRoom?' })).toHaveCount(0);
    // Both the permanent-room offer and the seasonal hat offer must fit on one line.
    const description = offer.getByText(
      /^(?:С аккаунтом она останется в списке — вернётесь без ссылки|С аккаунтом её увидят все в звонке)$/
    );
    await expect(description).toBeVisible();
    expect(
      await description.evaluate((element) => {
        const text = document.createRange();
        text.selectNodeContents(element);
        return text.getClientRects().length;
      })
    ).toBe(1);
    await expect(guest.getByRole('button', { name: 'Скопировать ссылку' })).toBeVisible();
    await expect(guest.getByRole('button', { name: 'Участники' })).toBeVisible();
    await expect(guest.getByRole('combobox', { name: 'Язык' })).toHaveCount(0);

    await guest.getByRole('button', { name: 'Настройки', exact: true }).click();
    const settings = guest.getByRole('dialog', { name: 'Настройки', exact: true });
    const profile = settings.getByRole('region', { name: 'Профиль', exact: true });
    const editName = profile.getByRole('button', { name: 'Изменить имя' });
    const nameInput = profile.getByRole('textbox', { name: 'Имя', exact: true });
    await expect(nameInput).toHaveCount(0);
    await editName.click();
    await nameInput.fill('Моё гостевое имя');
    await nameInput.press('Enter');
    await expect(nameInput).toHaveCount(0);
    await expect(editName).toBeFocused();
    await expect(profile.getByText('Моё гостевое имя', { exact: true })).toBeVisible();
    await expect(profile.getByText('гость', { exact: true })).toBeVisible();
    await expect(guest.locator('.participant--local')).toContainText('Моё гостевое имя');
    await expect(profile.getByRole('button', { name: 'Загрузить аватар' })).toBeVisible();
    const avatarButton = profile.getByRole('button', { name: 'Аватар профиля' });
    await avatarButton.hover();
    await expect(avatarButton.locator('.profile-card__avatar-overlay')).toHaveCSS('opacity', '1');
    const picker = guest.waitForEvent('filechooser');
    await avatarButton.click();
    await expect(picker).resolves.toBeTruthy();
    await settings.getByLabel('Аватар', { exact: true }).setInputFiles({
      name: 'avatar.png',
      mimeType: 'image/png',
      buffer: Buffer.from(AVATAR_PNG, 'base64')
    });
    const crop = guest.getByRole('dialog', { name: 'Аватар профиля' });
    const preview = crop.locator('.participant');
    await expect(preview).toBeVisible();
    await expect(preview.locator('img')).toBeVisible();
    const accent = await preview.evaluate((element) =>
      getComputedStyle(element).getPropertyValue('--participant-pastel')
    );
    expect(accent).toMatch(/^#[0-9a-f]{6}$/i);
    await crop.getByRole('button', { name: 'Готово' }).click();
    const remote = observer.locator('.participant').filter({ hasText: 'Моё гостевое имя' });
    const remoteAvatar = remote.locator('img');
    await expect(remoteAvatar).toHaveAttribute(
      'src',
      new RegExp(`^/api/rooms/${roomId}/peers/[\\w-]+/avatar\\?v=[a-f0-9]{24}$`)
    );
    await expect(remoteAvatar).toBeVisible();
    await expect(remote).toHaveCSS('--participant-pastel', accent);
    const avatarActions = profile.getByRole('group', { name: 'Аватар профиля' });
    await expect(avatarActions.getByRole('button', { name: 'Сменить аватар' })).toBeVisible();
    await avatarActions.getByRole('button', { name: 'Удалить аватар' }).click();
    await expect(profile.getByRole('button', { name: 'Загрузить аватар' })).toBeVisible();
    await expect(remoteAvatar).toHaveCount(0);
    await settings.getByRole('button', { name: 'Звук', exact: true }).click();
    await expect(settings.getByRole('combobox', { name: 'Микрофон' })).toBeVisible();
    await expect(settings.getByRole('switch', { name: 'Спрашивать перед переходом в другую комнату' })).toHaveCount(0);
    await settings.getByRole('button', { name: 'Внешний вид' }).click();
    await expect(settings.getByRole('combobox', { name: 'Язык' })).toBeVisible();
    const autoHide = settings.getByRole('switch', { name: 'Скрывать панель звонка' });
    await expect(autoHide).not.toBeChecked();
    await autoHide.click();
    await guest.keyboard.press('Escape');
    await expect(settings).toBeHidden();

    await guest.locator('.room-topbar__heading-title').click();
    await guest.keyboard.press('Escape');
    await guest.locator('.stage').hover();
    const slot = guest.locator('.room-cta-slot');
    await expect.poll(() => slot.evaluate((element) => element.getAnimations().length)).toBe(0);
    const up = (await boxOf(offer)).y;
    await guest.mouse.move(0, 0);
    await expect(guest.locator('.stage__dock')).toHaveCSS('opacity', '0');
    await expect(offer).toBeVisible();
    await expect.poll(async () => (await boxOf(offer)).y).toBeGreaterThan(up + 60);
    await offer.hover();
    await expect(guest.locator('.stage__dock')).toHaveCSS('opacity', '1');
    await expect.poll(async () => (await boxOf(offer)).y).toBeCloseTo(up, 0);
  } finally {
    await guest.context().close();
    await observer.context().close();
  }
});

test('a signed-in permanent room shows the timer by its name and keeps settings in the sidebar', async ({ page }) => {
  const login = uniqueLogin('docksettings');
  await registerViaUi(page, login);
  await dismissHatPromo(page);
  const roomId = await createPermanentRoom(page, `Settings ${login}`);
  await enterRoom(page, roomId);

  const dock = page.locator('.stage__dock');
  await expect(dock.getByRole('button', { name: 'Покинуть звонок' })).toBeVisible();
  await expect(dock.getByRole('button', { name: 'Настройки', exact: true })).toHaveCount(0);
  await expect(page.locator('.room-topbar__heading-main .room-call-timer')).toBeVisible();
  const invite = page.getByRole('button', { name: 'Пригласить', exact: true });
  const chatControls = page.getByRole('group', { name: 'Открыть раздел панели комнаты' });
  expect((await boxOf(invite)).height).toBe((await boxOf(chatControls)).height);
  await invite.click();
  await expect(page.getByRole('menuitem', { name: 'Скопировать ссылку' })).toBeVisible();
  await page.keyboard.press('Escape');

  const sidebarFeedback = page
    .getByRole('region', { name: 'Как вам VoiceRoom?' })
    .getByRole('button', { name: 'Написать разработчику' });
  await expect(sidebarFeedback).toBeVisible();
  await expect(sidebarFeedback).toHaveCSS('background-image', /linear-gradient.*conic-gradient/);
  await expect(sidebarFeedback).toHaveCSS('animation-iteration-count', 'infinite');
  const fill = await sidebarFeedback.evaluate((button) =>
    getComputedStyle(button).getPropertyValue('--ui-button-highlight-fill')
  );

  await page.getByRole('button', { name: 'Открыть настройки', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Настройки', exact: true });
  // The profile is edited on the card others see, so the login shows once, on it.
  await expect(settings.getByText(`@${login}`, { exact: true })).toHaveCount(1);
  await expect(
    settings.getByRole('region', { name: 'Профиль', exact: true }).getByText(`@${login}`, { exact: true })
  ).toBeVisible();
  await expect(settings.getByRole('textbox', { name: 'Имя', exact: true })).toHaveCount(0);
  await settings.getByRole('button', { name: 'Изменить имя' }).click();
  await expect(settings.getByRole('textbox', { name: 'Имя', exact: true })).toHaveValue(login);
  // Escape leaves the name as it was and keeps the settings open.
  await page.keyboard.press('Escape');
  await expect(settings.getByRole('textbox', { name: 'Имя', exact: true })).toHaveCount(0);
  await expect(settings).toBeVisible();

  const feedback = settings.getByRole('button', { name: 'Написать разработчику' });
  await expect(feedback).toBeVisible();
  await expect(feedback).toHaveCSS('height', '32px');
  await expect(feedback).toHaveCSS('--ui-button-highlight-fill', fill);
  await expect(feedback).toHaveCSS('animation-name', 'ui-button-highlight');
  await expect(feedback).toHaveCSS('animation-iteration-count', 'infinite');
  await expect(feedback).toHaveCSS('background-image', /conic-gradient/);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(feedback).toHaveCSS('animation-name', 'none');

  await settings.getByLabel('Аватар', { exact: true }).setInputFiles({
    name: 'avatar.png',
    mimeType: 'image/png',
    buffer: Buffer.from(AVATAR_PNG, 'base64')
  });
  const crop = page.getByRole('dialog', { name: 'Аватар профиля' });
  const [uploaded] = await Promise.all([
    page.waitForResponse(
      (response) => response.url().endsWith('/api/auth/avatar') && response.request().method() === 'POST'
    ),
    crop.getByRole('button', { name: 'Готово' }).click()
  ]);
  expect(uploaded.status(), 'the account avatar upload succeeds').toBe(200);
  await expect(crop).toBeHidden();
  const editAvatar = settings.getByRole('button', { name: 'Сменить аватар' });
  const deleteAvatar = settings.getByRole('button', { name: 'Удалить аватар' });
  const editBox = await boxOf(editAvatar);
  const deleteBox = await boxOf(deleteAvatar);
  expect(editBox.x + editBox.width).toBeCloseTo(deleteBox.x, 3);
  expect(editBox.height).toBe(deleteBox.height);

  await settings.getByRole('button', { name: 'Звук', exact: true }).click();
  await expect(settings.getByRole('combobox', { name: 'Микрофон' })).toBeVisible();
  await settings.getByRole('button', { name: 'Внешний вид' }).click();
  await expect(settings.getByRole('combobox', { name: 'Язык' })).toBeVisible();
  const autoHide = settings.getByRole('switch', { name: 'Скрывать панель звонка' });
  await expect(autoHide).not.toBeChecked();
  await autoHide.click();
  await expect(autoHide).toBeChecked();
  await expect(dock).toHaveCSS('opacity', '1');
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('voiceroom.dockAutoHide'))).toBe('true');
});

test('a guest creates an account from the room and is back in the same call as that account', async ({
  browser,
  page,
  baseURL
}) => {
  await registerViaUi(page, uniqueLogin('ctahost'));
  const roomName = `CTA ${uniqueLogin('room')}`;
  const roomId = await createPermanentRoom(page, roomName);

  const guest = await joinAsGuest(browser, baseURL, roomId);
  try {
    const call = guest.getByRole('complementary', { name: 'Создать аккаунт' });
    // In the New Year season the offer is the hat instead.
    await expect(call).toContainText(
      /Сохраните эту комнату за собой|Наденьте новогоднюю шапку|Успейте за шапкой|Шапка «Новогодняя ночь» ждёт/
    );
    await call.getByRole('button', { name: 'Создать аккаунт' }).click();

    const login = uniqueLogin('ctaguest');
    const reloaded = guest.waitForEvent('load');
    await fillRegistration(guest, login);
    await reloaded;

    await expect(guest).toHaveURL(new RegExp(`/r/${roomId}$`));
    await expect(guest.locator('.room-topbar__status--connected')).toBeAttached({ timeout: 30_000 });
    await expect(guest.getByRole('button', { name: 'Открыть снова' })).toHaveCount(0);
    await expect(guest.getByRole('complementary', { name: 'Создать аккаунт' })).toHaveCount(0);

    const me = parse(Me, await (await guest.context().request.get('/api/auth/me')).json());
    expect(me.user?.login).toBe(login);
    const rooms = parse(RoomList, await (await guest.context().request.get('/api/auth/rooms')).json());
    expect(rooms.rooms.some((room) => room.roomId === roomId)).toBe(true);
  } finally {
    await guest.context().close();
  }
});

test('a guest leaving a permanent room is offered an account that keeps the room', async ({
  browser,
  page,
  baseURL
}) => {
  await registerViaUi(page, uniqueLogin('leavehost'));
  const roomName = `Leave ${uniqueLogin('room')}`;
  const roomId = await createPermanentRoom(page, roomName);

  // On the night of 1 January this screen offers the night's hat instead.
  const guest = await joinAsGuest(browser, baseURL, roomId, false, ORDINARY_DAY);
  try {
    await guest.getByRole('button', { name: 'Покинуть звонок' }).click();
    const screen = guest.getByRole('dialog', { name: 'Вы вышли из комнаты' });
    await expect(screen).toContainText('вернётесь сюда без ссылки');
    await screen.getByRole('button', { name: 'Создать аккаунт' }).click();

    const login = uniqueLogin('leaveguest');
    await Promise.all([guest.waitForURL((url) => url.pathname === '/app'), fillRegistration(guest, login)]);
    await expect(guest.locator('.voice-home__card', { hasText: roomName }).first()).toBeVisible({ timeout: 15_000 });
  } finally {
    await guest.context().close();
  }
});
