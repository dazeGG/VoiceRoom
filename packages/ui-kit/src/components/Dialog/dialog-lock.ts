import { computed, inject, provide, type ComputedRef, type InjectionKey } from 'vue';

const DIALOG_LOCK: InjectionKey<ComputedRef<'' | undefined>> = Symbol('dialog-lock');

/**
 * The value of a dialog's `data-vr-locked` attribute: present when the dialog
 * asks for it or was opened from inside a locked one, absent otherwise.
 */
export function useDialogLock(locked: () => boolean | undefined): ComputedRef<'' | undefined> {
  const inherited = inject(DIALOG_LOCK, null);
  const lock = computed(() => (locked() || inherited?.value !== undefined ? '' : undefined));
  provide(DIALOG_LOCK, lock);
  return lock;
}
