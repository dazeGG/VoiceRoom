// History entries for the screens a phone opens over its lists (a conversation, a room, search,
// the notification inbox): the back button and gesture return to the list, and a screen closed
// from its own button takes its entry with it. The desktop has no such screens.

import { isRecord } from '@voiceroom/shared/guards';
import { onScopeDispose, shallowRef, watch } from 'vue';
import { phoneScreenPath, readPhoneScreens, type PhoneScreenName } from './phone-screens';
import { useLeaveGuard } from './use-leave-guard';
import type { Router } from 'vue-router';
import { APP_HOME, dmPath } from '@/shared/app-home';
import { shallowPush, shallowReplace } from '@/shared/utils/shallow-routing';

export interface PhoneHistoryOptions {
  /**
   * `dm:<peer>`, `room:<id>`, any other name, or null on a list. Undefined while the page does not
   * have the phone layout: a window that changes its width neither opens nor closes a screen.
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
  const [kind, id = '', message = ''] = screen.split(':');
  if (kind === 'mention') {
    const params = new URLSearchParams(window.location.search);
    return params.get('room') === id && params.get('message') === message;
  }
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
    const [kind, id = '', message = ''] = next.split(':');
    let path = window.location.pathname + window.location.search;
    if (kind === 'dm') path = dmPath(id);
    if (kind === 'mention') path = APP_HOME + '?' + new URLSearchParams({ room: id, message }).toString();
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
  const stopAfterEach = router.afterEach((to, from, failure) => {
    const returnedFromAccount = from.query.phone && !to.query.phone;
    if (!failure && current === null && !closing && (returnedFromAccount || !options.screen())) list = position();
  });
  window.addEventListener('popstate', onPopState);
  return () => {
    stopWatch();
    stopAfterEach();
    window.removeEventListener('popstate', onPopState);
  };
}

/** Account screens have an address at each level, so Forward and a reload can restore them. */
export function usePhoneScreenHistory(router: Router, phoneLayout: () => boolean, onScreen: () => void) {
  const { currentRoute } = router;
  const screens = shallowRef<PhoneScreenName[]>([]);
  const guard = useLeaveGuard();
  let actions = Promise.resolve();
  let pastStack: (() => void) | undefined;

  function path(stack: PhoneScreenName[]): string {
    const { path, query, hash } = currentRoute.value;
    const { phone: _phone, ...rest } = query;
    return router.resolve({ path, query: { ...rest, phone: stack.length ? stack.join('.') : undefined }, hash })
      .fullPath;
  }

  function show(stack: PhoneScreenName[]): void {
    screens.value = stack;
    if (stack.length) onScreen();
  }

  const removeGuard = router.beforeEach((to, from) => {
    if (!screens.value.length || to.fullPath === from.fullPath) return;
    if (to.path === from.path && to.query.phone === from.query.phone) return;
    return guard.confirmLeave();
  });
  const removeListener = router.afterEach((to, _from, failure) => {
    if (failure) {
      pastStack = undefined;
      return;
    }
    const next = readPhoneScreens(to.query.phone);
    if (phoneLayout() || screens.value.length) show(next);
    if (!next.length && pastStack) {
      const go = pastStack;
      pastStack = undefined;
      go();
    }
  });
  onScopeDispose(() => {
    removeGuard();
    removeListener();
  });

  function hasParent(): boolean {
    return router.options.history.state.back === path(screens.value.slice(0, -1));
  }

  async function pushScreens(next: PhoneScreenName[]): Promise<void> {
    for (let depth = screens.value.length + 1; depth <= next.length; depth += 1) {
      await shallowPush(router, path(next.slice(0, depth)));
      if (screens.value.length !== depth) break;
    }
  }

  const stopPortrait = watch(
    phoneLayout,
    (active) => {
      if (!active) return;
      const stack = readPhoneScreens(currentRoute.value.query.phone);
      show(stack);
      if (!stack.length || hasParent()) return;
      // A copied address has no local parent entries. Build them below the requested screen.
      actions = actions.then(async () => {
        await shallowReplace(router, path([]));
        await pushScreens(stack);
      });
    },
    { immediate: true }
  );
  onScopeDispose(stopPortrait);

  function openScreen(name: PhoneScreenName): void {
    actions = actions.then(async () => {
      const next = phoneScreenPath(name);
      const old = screens.value;
      const common = old.findIndex((screen, index) => next[index] !== screen);
      if (common !== -1) {
        if (old.length === common + 1 && next.length > common) {
          const sibling = next.slice(0, old.length);
          await shallowReplace(router, path(sibling));
          if (screens.value.join('.') !== sibling.join('.')) return;
        } else {
          await moveBack(old.length - common);
          if (screens.value.length !== common) return;
        }
      }
      await pushScreens(next);
    });
  }

  function moveBack(steps: number): Promise<void> {
    return new Promise((resolve) => {
      const stop = router.afterEach(() => {
        stop();
        resolve();
      });
      router.go(-steps);
    });
  }

  function closeScreen(): void {
    actions = actions.then(async () => {
      if (!screens.value.length) return;
      if (hasParent()) await moveBack(1);
      else await shallowReplace(router, path(screens.value.slice(0, -1)));
    });
  }

  function leaveScreens(go: () => void): void {
    actions = actions.then(async () => {
      if (!screens.value.length) {
        go();
        return;
      }
      pastStack = go;
      if (hasParent()) await moveBack(screens.value.length);
      else await shallowReplace(router, path([]));
    });
  }

  return { screens, openScreen, closeScreen, leaveScreens, leaving: guard.leaving, answerLeave: guard.answer };
}
