// The phone emoji panel takes the keyboard's place: opening it puts the
// keyboard away, closing it brings the keyboard back with the caret where it was.

import { ref, type Ref } from 'vue';
import type { ComposerHandle } from './composer-handle';

export function useComposerEmojiPanel(input: Ref<ComposerHandle | null>) {
  const open = ref(false);
  const height = ref(0);

  function toggle(panelHeight: number): void {
    const field = input.value;
    if (!open.value) {
      height.value = panelHeight;
      field?.blur();
      open.value = true;
      return;
    }
    open.value = false;
    if (!field) return;
    const caret = field.getSelection();
    field.focus();
    field.setSelection(caret.start, caret.end);
  }

  function insert(emoji: string): void {
    input.value?.insertText(emoji, { focus: false });
  }

  return { open, height, toggle, insert, close: () => (open.value = false) };
}
