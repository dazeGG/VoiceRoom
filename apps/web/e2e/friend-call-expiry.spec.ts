import { expect, test } from '@playwright/test';
import { chatRow, openFriendChat } from './helpers';
import { befriend, controls, dm, stage } from './friend-call-helpers';

test('an expired attempt shows one missed call while the caller can still wait', async ({ browser, page, baseURL }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({ ...(baseURL && { baseURL }), locale: 'ru-RU' });
  try {
    const recipient = await context.newPage();
    const { callerName, recipientName } = await befriend(page, recipient);
    await openFriendChat(page, recipientName);
    await dm(page).getByRole('button', { name: 'Позвонить', exact: true }).click();
    const card = recipient.getByRole('region', { name: `${callerName} звонит вам` });
    await expect(card).toBeVisible();
    const missedBadge = chatRow(recipient, callerName).getByRole('img', { name: '1 пропущенный звонок' });
    await expect(missedBadge).toBeVisible({ timeout: 55_000 });
    await expect(card).toBeHidden();
    await expect(stage(page, recipientName).getByRole('button', { name: 'Позвонить снова' })).toBeVisible();

    await chatRow(recipient, callerName).click();
    const missed = dm(recipient).getByRole('article');
    await expect(missed).toContainText('Пропущенный звонок');
    await expect(missedBadge).toBeHidden();
    await controls(page).getByRole('button', { name: 'Завершить', exact: true }).click();
    await expect(dm(page).getByRole('article')).toContainText('Нет ответа');
    await expect(missed.getByRole('button', { name: 'Перезвонить' })).toBeVisible();
  } finally {
    await context.close();
  }
});
