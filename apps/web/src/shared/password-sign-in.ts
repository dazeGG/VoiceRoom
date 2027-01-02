// A browser offers to save a typed password with a banner of its own, and a
// permission request made at the same time queues behind it, unseen. Nothing says
// when that banner is gone, so automatic requests wait for the next visit.

import { ref } from 'vue';

const typed = ref(false);

export function markPasswordSignIn(): void {
  typed.value = true;
}

/** A password was entered since the page loaded. Reactive. */
export function signedInWithPasswordThisVisit(): boolean {
  return typed.value;
}
