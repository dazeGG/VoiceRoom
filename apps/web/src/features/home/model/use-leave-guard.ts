// Keeps a draft from being dropped by accident. The part that would lose
// something says so; whatever would unmount it goes through `leave` and waits
// for the answer.
import { inject, provide, shallowRef, type InjectionKey } from 'vue';

interface Leaving {
  go(): void;
  stay?: (() => void) | undefined;
}

interface LeaveGuard {
  /** Registers a draft; returns how to take it back. */
  keep(unsaved: () => boolean): () => void;
}

const LEAVE_GUARD: InjectionKey<LeaveGuard> = Symbol('leave-guard');

export function useLeaveGuard() {
  let unsaved: (() => boolean) | undefined;
  /** What is waiting for the answer. */
  const leaving = shallowRef<Leaving>();

  provide(LEAVE_GUARD, {
    keep(check) {
      unsaved = check;
      return () => {
        if (unsaved === check) unsaved = undefined;
      };
    }
  });

  function leave(go: () => void, stay?: () => void): void {
    if (leaving.value) stay?.();
    else if (unsaved?.()) leaving.value = { go, stay };
    else go();
  }

  function answer(discard: boolean): void {
    const waiting = leaving.value;
    leaving.value = undefined;
    if (discard) waiting?.go();
    else waiting?.stay?.();
  }

  function confirmLeave(): Promise<boolean> {
    return new Promise((resolve) =>
      leave(
        () => resolve(true),
        () => resolve(false)
      )
    );
  }

  return { leaving, leave, answer, confirmLeave };
}

/** For the part with the draft; outside a guard nothing asks. */
export function useUnsavedDraft(unsaved: () => boolean): () => void {
  return inject(LEAVE_GUARD, null)?.keep(unsaved) ?? (() => {});
}
