// The lobby's chunks. A phone's lists are a chunk of their own, asked
// for together with the lobby rather than after it has rendered. A failed
// download is dropped here; the component that needs it asks again.

import { isPhoneLayout } from '@/platform/phone-layout';

export const loadPhoneHome = () => import('./components/phone/PhoneHome.vue');

export function loadLobbyPage() {
  if (isPhoneLayout()) void loadPhoneHome().catch(() => {});
  return import('./LobbyPage.vue');
}
