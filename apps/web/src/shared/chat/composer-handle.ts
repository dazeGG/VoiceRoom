// What a parent may do with a mounted EmojiComposer, typed so the calls are
// checked (a bare component instance type reads as `any` to the linter).

export interface TextSelection {
  start: number;
  end: number;
}

export interface ComposerHandle {
  focus(): void;
  blur(): void;
  getSelection(): TextSelection;
  setSelection(start: number, end?: number): void;
  /**
   * Puts text where the caret was; false when the field refused it. `focus: false`
   * leaves the field unfocused, so a phone keyboard stays down.
   */
  insertText(text: string, options?: { focus?: boolean }): boolean;
}
