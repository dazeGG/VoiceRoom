// History entries for the screens a phone opens over its lists (a conversation, a room, search,
// the notification inbox): the back button and gesture return to the list, and a screen closed
// from its own button takes its entry with it. The desktop has no such screens.

import { isRecord } from '@voiceroom/shared/guards';
import { watch } from 'vue';
import type { Router } from 'vue-router';
import { APP_HOME, dmPath } from '@/shared/app-home';
import { shallowPush, shallowReplace } from '@/shared/utils/shallow-routing';

export interface PhoneHistoryOptions {
  /**
   * `dm:<peer>`, `room:<id>`, any other name, or null on a list. Undefined while the page is not a
   * portrait phone: turning it to landscape neither opens nor closes a screen.
   */
  screen: () => string | null | undefined;
  /** Returns to the list, after the back button took the screen's entry. */
  close: () => void;
}

/** The router's state of the entry shown. History types it as any; it is read as unknown. */
function entryState(): unknown {
  const history: { readonly state: unknown } = window.history;
  return history.state;
}

function position(): number {
  const state = entryState();
  return isRecord(state) && typeof state.position === 'number' ? state.position : 0;
}

/** The address a screen already has without an entry written here: a push link or the voice room. */
function isAddressed(screen: string): boolean {
  const [kind, id = ''] = screen.split(':');
  if (kind === 'dm') return new URLSearchParams(window.location.search).get('dm') === id;
  if (kind === 'room') return window.location.pathname === `/r/${encodeURIComponent(id)}`;
  return false;
}

/** The entry below is the list's: a conversation the page was reloaded in. */
function isAboveList(): boolean {
  const state = entryState();
  return isRecord(state) && state.back === APP_HOME;
}

/** Returns the teardown. */
export function followPhoneHistory(options: PhoneHistoryOptions, router: Router): () => void {
  let current: string | null = null;
  /** The position of the list's entry. */
  let list = position();
  let closing = false;

  function sync(next: string | null | undefined): void {
    if (next === undefined) return;
    const previous = current;
    current = next;
    // The step back to the list is still on its way; the new screen gets its entry after it.
    if (closing) return;
    if (next === null) {
      if (previous !== null && position() > list) {
        closing = true;
        router.go(list - position());
      }
      return;
    }
    if (isAddressed(next)) {
      if (previous === null && isAboveList()) list = Math.min(list, position() - 1);
      return;
    }
    const [kind, id = ''] = next.split(':');
    const path = kind === 'dm' ? dmPath(id) : `${window.location.pathname}${window.location.search}`;
    // One entry above the list, whatever screen replaces another.
    if (position() > list) void shallowReplace(router, path);
    else void shallowPush(router, path);
  }

  function onPopState(): void {
    if (closing) {
      closing = false;
      const opened = current;
      current = null;
      if (opened === null) options.close();
      else sync(opened);
      return;
    }
    if (current === null || position() > list) return;
    current = null;
    options.close();
  }

  const stopWatch = watch(options.screen, sync, { immediate: true });
  const stopAfterEach = router.afterEach(() => {
    if (current === null && !options.screen() && !closing) list = position();
  });
  window.addEventListener('popstate', onPopState);
  return () => {
    stopWatch();
    stopAfterEach();
    window.removeEventListener('popstate', onPopState);
  };
}
