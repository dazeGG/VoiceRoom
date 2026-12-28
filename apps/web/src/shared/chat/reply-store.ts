import { REPLY_PREVIEW_TEXT_MAX_LENGTH } from '@voiceroom/shared/messaging-send';

export interface ReplyAuthor {
  id?: string | undefined;
  name?: string | undefined;
}

export interface ReplyTarget {
  messageId: string;
  deleted: boolean;
  author?: ReplyAuthor | undefined;
  text?: string | undefined;
  voice?: boolean | undefined;
}

/** The quote of a message as the server will send it back with the reply to it. */
export function replyQuote(messageId: string, author: ReplyAuthor, text: string, voice?: boolean): ReplyTarget {
  const line = text.trim().replace(/\s+/g, ' ').slice(0, REPLY_PREVIEW_TEXT_MAX_LENGTH);
  return { messageId, deleted: false, author, ...(line && { text: line }), ...(voice && { voice: true }) };
}
