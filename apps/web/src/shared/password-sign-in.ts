// A browser offers to save a typed password with a banner of its own, and a
// permission request made at the same time queues behind it, unseen. Nothing says
// when that banner is gone, so automatic requests wait for the next visit. iOS
// asks in a dialog over the page, and there the first sign-in is the first
// launch of the installed app, so nothing waits.

import { ref } from 'vue';
import { isIos } from '@/platform/ios-home-screen';

const typed = ref(false);

export function markPasswordSignIn(): void {
  typed.value = true;
}

/** A password was entered since the page loaded, and its banner may hide a request. Reactive. */
export function passwordBannerMayBeOpen(): boolean {
  return typed.value && !isIos();
}
