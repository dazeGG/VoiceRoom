import { expect, type Page } from '@playwright/test';
import { incomingFriendRequestIds, registerViaUi, uniqueLogin } from './helpers';

export async function befriend(caller: Page, recipient: Page) {
  const callerName = uniqueLogin('callhost');
  const recipientName = uniqueLogin('callfriend');
  await registerViaUi(caller, callerName);
  await registerViaUi(recipient, recipientName);
  const request = await caller.context().request.post('/api/friends/requests', { data: { login: recipientName } });
  expect(request.ok()).toBe(true);
  const [requestId] = await incomingFriendRequestIds(recipient);
  expect(requestId).toBeTruthy();
  const accepted = await recipient.context().request.post(`/api/friends/requests/${requestId}/accept`, { data: {} });
  expect(accepted.ok()).toBe(true);
  await Promise.all([caller.goto('/app'), recipient.goto('/app')]);
  return { callerName, recipientName };
}

export const dm = (page: Page) => page.getByRole('region', { name: 'Личные сообщения' });
export const stage = (page: Page, name: string) => dm(page).getByRole('region', { name: `Звонок: ${name}` });
export const controls = (page: Page) => page.getByRole('group', { name: 'Управление звонком' });
