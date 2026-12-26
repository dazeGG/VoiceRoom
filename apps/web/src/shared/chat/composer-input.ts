// What the room composer and the direct-message composer do with a key press
// and a paste in the same way.

import { t } from '@/shared/i18n';
import { filesFromClipboard, type AttachmentComposeStore } from './attachment-compose';

export function entersNewLine(): boolean {
  return window.matchMedia?.('(pointer: coarse)').matches ?? false;
}

/** Enter sends (Shift+Enter breaks the line); ArrowUp in an empty field edits the last own message, like Discord. */
export function sendOrEditLast(
  event: KeyboardEvent,
  composer: { empty: boolean; send: () => void; editLast: () => boolean }
): void {
  // Safari may end composition before the confirming Enter keydown.
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- IME compatibility: MDN keydown recommends keyCode 229.
  if (event.isComposing || event.keyCode === 229) return;
  // On a touch keyboard Enter breaks the line; the send button sends.
  if (event.key === 'Enter' && !event.shiftKey && !entersNewLine()) {
    event.preventDefault();
    composer.send();
    return;
  }
  if (event.key === 'ArrowUp' && composer.empty && composer.editLast()) event.preventDefault();
}

/** Accepted pasted files join the message; regular text continues to paste normally. */
export async function pasteAttachments(
  media: AttachmentComposeStore | null,
  event: ClipboardEvent,
  onError: (message: string) => void
): Promise<void> {
  if (!media) return;
  const files = filesFromClipboard(event);
  if (!files.length) return;
  event.preventDefault();
  try {
    await media.addFiles(files);
  } catch (cause) {
    onError(cause instanceof Error ? cause.message : t('Не удалось вставить файл'));
  }
}
