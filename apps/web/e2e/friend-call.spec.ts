import { expect, test, type Page } from '@playwright/test';
import { boxOf, openFriendChat } from './helpers';
import { befriend, controls, dm, stage } from './friend-call-helpers';

const dmHeader = (page: Page) => dm(page).locator('.dm-view__header');

test('friends answer a DM call, return from the rail, and see the completed call in both threads', async ({
  browser,
  page,
  baseURL
}) => {
  const context = await browser.newContext({ ...(baseURL && { baseURL }), locale: 'ru-RU' });
  try {
    const recipient = await context.newPage();
    const { callerName, recipientName } = await befriend(page, recipient);
    await openFriendChat(page, recipientName);
    await dm(page).getByRole('button', { name: 'Позвонить', exact: true }).click();
    await recipient
      .getByRole('region', { name: `${callerName} звонит вам` })
      .getByRole('button', { name: 'Принять', exact: true })
      .click();
    await expect(dmHeader(page).getByRole('timer')).toContainText('в звонке ·', { timeout: 20_000 });
    await expect(dmHeader(recipient).getByRole('timer')).toContainText('в звонке ·', { timeout: 20_000 });
    await expect(page).toHaveURL(/[?]dm=[^&#]+$/);
    await expect(recipient).toHaveURL(/[?]dm=[^&#]+$/);

    // The call is end-to-end encrypted, and both sides show the same 4-emoji code to compare.
    const safetyCode = async (viewer: Page, peerName: string) => {
      await stage(viewer, peerName)
        .getByRole('button', { name: 'Звонок защищён сквозным шифрованием' })
        .click({ timeout: 20_000 });
      const code = viewer.getByRole('list', { name: 'Код проверки звонка' });
      await expect(code.getByRole('listitem')).toHaveCount(4);
      const text = await code.textContent();
      await viewer.keyboard.press('Escape');
      return text;
    };
    const [callerCode, recipientCode] = [
      await safetyCode(page, recipientName),
      await safetyCode(recipient, callerName)
    ];
    expect(callerCode).toBeTruthy();
    expect(recipientCode).toBe(callerCode);

    const live = dm(page).getByRole('article');
    await expect(live).toContainText('Вы в звонке');
    const composer = dm(page).getByRole('textbox');
    await expect(composer).toBeVisible();
    const divider = dm(page).getByRole('separator', { name: 'Высота звонка' });
    const initialHeight = await divider.getAttribute('aria-valuetext');
    const { x, y, width, height } = await boxOf(divider);
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2, y + height / 2 + 48, { steps: 6 });
    await page.mouse.up();
    await expect(divider).not.toHaveAttribute('aria-valuetext', initialHeight ?? '');
    const chosenHeight = await divider.getAttribute('aria-valuetext');
    await stage(page, recipientName).getByRole('button', { name: 'Развернуть' }).click();
    await expect(composer).toBeHidden();
    await stage(page, recipientName).getByRole('button', { name: 'Свернуть' }).click();
    await expect(composer).toBeVisible();
    await expect(divider).toHaveAttribute('aria-valuetext', chosenHeight ?? '');

    await page.getByRole('button', { name: /VoiceRoom/ }).click();
    await expect(stage(page, recipientName)).toBeHidden();
    const rail = page.getByRole('region', { name: 'Активный звонок' });
    await rail.getByRole('button', { name: 'Вернуться в звонок' }).click();
    await expect(stage(page, recipientName)).toBeVisible();
    await expect(divider).toHaveAttribute('aria-valuetext', chosenHeight ?? '');
    await controls(page).getByRole('button', { name: 'Завершить', exact: true }).click();
    await expect(stage(recipient, callerName).getByRole('button', { name: 'Позвонить снова' })).toBeVisible();
    await controls(recipient).getByRole('button', { name: 'Завершить', exact: true }).click();
    await expect(dm(page).getByRole('article')).toContainText('Исходящий звонок');
    await expect(dm(recipient).getByRole('article')).toContainText('Входящий звонок');
  } finally {
    await context.close();
  }
});

for (const capture of ['browser', 'desktop'] as const) {
  test(`a friend can watch an encrypted screen shared through the ${capture} picker`, async ({
    browser,
    page,
    baseURL
  }) => {
    test.setTimeout(120_000);
    const context = await browser.newContext({ ...(baseURL && { baseURL }), locale: 'ru-RU' });
    try {
      await page.addInitScript((useDesktopPicker) => {
        let staged = !useDesktopPicker;
        if (useDesktopPicker) {
          window.voiceRoomDesktopCapture = {
            async openPicker() {
              staged = true;
              return { profileId: 'balanced-30', streamAudioEnabled: false };
            }
          };
        }
        navigator.mediaDevices.getDisplayMedia = () => {
          if (!staged) throw new Error('Desktop picker did not stage a capture source');
          return navigator.mediaDevices.getUserMedia({ audio: false, video: true });
        };
      }, capture === 'desktop');
      const recipient = await context.newPage();
      const { callerName, recipientName } = await test.step('Pair friends', () => befriend(page, recipient));
      await openFriendChat(page, recipientName);
      await dm(page).getByRole('button', { name: 'Позвонить', exact: true }).click();
      await recipient
        .getByRole('region', { name: `${callerName} звонит вам` })
        .getByRole('button', { name: 'Принять', exact: true })
        .click();
      await test.step('Wait for encrypted call connection', async () => {
        await expect(
          stage(page, recipientName).getByRole('button', { name: 'Звонок защищён сквозным шифрованием' })
        ).toBeVisible({ timeout: 20_000 });
        await expect(
          stage(recipient, callerName).getByRole('button', { name: 'Звонок защищён сквозным шифрованием' })
        ).toBeVisible({ timeout: 20_000 });
      });

      await page.bringToFront();
      const start = controls(page).getByRole('button', { name: 'Показать экран', exact: true });
      await test.step('Capture and publish the screen', async () => {
        await start.click();
        await expect(controls(page).getByRole('button', { name: 'Закончить стрим' })).toBeEnabled({ timeout: 20_000 });
      });

      await recipient.bringToFront();
      const watch = stage(recipient, callerName).getByRole('button', { name: 'Смотреть экран', exact: true });
      const screen = stage(recipient, callerName).locator('#screenVideo');
      await test.step('Subscribe and receive the first video frame', async () => {
        await watch.click();
        await expect
          .poll(() => screen.evaluate((video) => (video instanceof HTMLVideoElement ? video.videoWidth : 0)), {
            timeout: 20_000
          })
          .toBeGreaterThan(0);
      });

      await page.bringToFront();
      await controls(page).getByRole('button', { name: 'Закончить стрим' }).click();
      await expect(screen).toBeHidden();
    } finally {
      await context.close();
    }
  });
}
