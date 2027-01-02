// The phone lobby (bottom bar, one screen at a time) is for a phone however it is
// held. The call screens keep their own portrait query in @voiceroom/call.

import { PORTRAIT_PHONE_QUERY } from '@voiceroom/call/portrait-phone-query';
import { onScopeDispose, readonly, ref } from 'vue';

/**
 * A phone on its side: a touch screen too low for the desktop lobby. A tablet is
 * taller than this, and a narrow desktop window is driven by a mouse.
 */
export const SIDEWAYS_PHONE_QUERY = '(orientation: landscape) and (pointer: coarse) and (max-height: 500px)';

function queries(): MediaQueryList[] {
  if (typeof window.matchMedia !== 'function') return [];
  return [window.matchMedia(PORTRAIT_PHONE_QUERY), window.matchMedia(SIDEWAYS_PHONE_QUERY)];
}

export function isPhoneLayout(): boolean {
  return queries().some((query) => query.matches);
}

/** `phone`: the lobby is a phone's; `sideways`: and that phone is on its side. */
export function usePhoneLayout() {
  const [upright, onSide] = queries();
  const phone = ref(false);
  const sideways = ref(false);
  // Both are read at once: turning the phone flips one query before the other
  // reports, and the lobby must not pass through the desktop layout on the way.
  function update(): void {
    sideways.value = onSide?.matches ?? false;
    phone.value = sideways.value || (upright?.matches ?? false);
  }
  update();
  upright?.addEventListener('change', update);
  onSide?.addEventListener('change', update);
  onScopeDispose(() => {
    upright?.removeEventListener('change', update);
    onSide?.removeEventListener('change', update);
  });
  return { phone: readonly(phone), sideways: readonly(sideways) };
}
