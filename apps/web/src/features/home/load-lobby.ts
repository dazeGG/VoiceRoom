// The lobby's chunks. A portrait phone's lists are a chunk of their own, asked
// for together with the lobby rather than after it has rendered. A failed
// download is dropped here; the component that needs it asks again.

import { PORTRAIT_PHONE_QUERY } from '@voiceroom/call/portrait-phone-query';

export const loadPhoneHome = () => import('./components/phone/PhoneHome.vue');

export function loadLobbyPage() {
  if (window.matchMedia?.(PORTRAIT_PHONE_QUERY).matches) void loadPhoneHome().catch(() => {});
  return import('./LobbyPage.vue');
}
