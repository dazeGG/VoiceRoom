import type { InjectionKey, Ref } from 'vue';

/** True inside a context menu shown as a bottom sheet. */
export const contextMenuSheetKey: InjectionKey<Readonly<Ref<boolean>>> = Symbol('context-menu-sheet');
