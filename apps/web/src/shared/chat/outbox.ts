import type { Attachment } from '@voiceroom/shared/contracts/messages';
import type { RoomMessageContentV1 } from '@voiceroom/shared/room-message-content';
import { t } from '@/shared/i18n';
import { currentErrorMessage } from '@/shared/i18n/localized-text';
import { markInstallEarned } from '@/shared/install-offer';
import { shallowRef } from 'vue';
import { newId } from '../new-id';
import type { ReplyTarget } from './reply-store';

// Messages on their way out of one conversation. The field empties the moment
// a message is sent, the message shows in the chat until the server has it,
// and the next one can be written meanwhile. They go out one at a time, in the
// order they were written. A failed one stays in the chat with its error, to
// be sent again or dropped, while the ones after it carry on.

export type OutgoingState = 'queued' | 'sending' | 'failed';

export interface Outgoing<Payload> {
  /** Stable for the message's life here; also keys its row in the chat. */
  localId: string;
  payload: Payload;
  // What the chat shows until the server's copy takes over. Kept beside the
  // payload, which goes out as it is: none of this is ever sent.
  attachments: readonly Attachment[];
  reply?: ReplyTarget | undefined;
  /** When it was written here. */
  createdAt: number;
  /** Messages that cannot be this one's copy: the chat had them already, or they are another's. */
  seen: Set<string>;
  /** The server's time of the newest message the chat had: its copy is not older. */
  since: number;
  state: OutgoingState;
  error: string;
}

/** What the chat knows about a message as it is written; none of it goes to the server. */
export interface OutgoingContext {
  attachments?: readonly Attachment[] | undefined;
  reply?: ReplyTarget | undefined;
  /** The messages the chat has at this moment. */
  before?: readonly { id: string; createdAt: number }[] | undefined;
}

/** What every outbox payload has, so the chat can show it and tell its copy. */
export interface OutgoingPayload {
  text: string;
  content?: RoomMessageContentV1 | undefined;
  attachmentIds?: readonly string[] | undefined;
  replyTo?: { messageId: string } | undefined;
}

/** One row on its way, as OutgoingBubble draws it. */
export interface OutgoingRow {
  attachments: readonly Attachment[];
  /** Files the chat has no copy of (a voice message): only counted. */
  uncopied: number;
  text: string;
  content?: RoomMessageContentV1 | undefined;
  reply?: ReplyTarget | undefined;
  createdAt: number;
  /** A direct message: pictures above the text, and a mark of how far it got. */
  dm: boolean;
  phone: boolean;
  failed: boolean;
}

/** An own message the chat shows. */
export interface ShownMessage {
  id: string;
  createdAt: number;
  text: string;
  replyTo?: string | undefined;
  attachments?: readonly { id: string }[] | undefined;
}

// Without a message to compare with, this much may separate the two clocks.
const CLOCK_SLACK_MS = 5 * 60 * 1000;
const lines = (text: string): string => text.replace(/\r\n?/g, '\n');

/**
 * The items the chat does not show yet: the live copy of a message can arrive
 * before the answer to its send. Files belong to one message, so their ids tell
 * it. Text alone is told by its words and reply target, and only for the one
 * message being sent: the others have not reached the server, and a failed one
 * stays until it is retried or dropped.
 */
export function notYetShown<Payload extends OutgoingPayload>(
  items: readonly Outgoing<Payload>[],
  shown: readonly ShownMessage[]
): Outgoing<Payload>[] {
  if (!items.length) return [];
  const attached = new Set(shown.flatMap((message) => message.attachments?.map(({ id }) => id) ?? []));
  return items.filter(({ payload, state, seen, since }) => {
    if (payload.attachmentIds?.length) return !payload.attachmentIds.some((id) => attached.has(id));
    if (state !== 'sending') return true;
    return !shown.some(
      (message) =>
        !seen.has(message.id) &&
        message.createdAt >= since &&
        !message.attachments?.length &&
        message.replyTo === payload.replyTo?.messageId &&
        lines(message.text) === lines(payload.text)
    );
  });
}

export interface OutboxOptions<Payload, Message> {
  /** Posts one message; the key makes a repeat of the same message store it once. */
  deliver: (payload: Payload, idempotencyKey: string) => Promise<Message>;
  /** The server has the message: it joins the chat for real. */
  onSent: (message: Message) => void;
}

export class Outbox<Payload, Message extends { id: string }> {
  readonly #items = shallowRef<Outgoing<Payload>[]>([]);
  #options: OutboxOptions<Payload, Message>;
  #draining = false;

  constructor(options: OutboxOptions<Payload, Message>) {
    this.#options = options;
  }

  get items(): Outgoing<Payload>[] {
    return this.#items.value;
  }

  set items(value: Outgoing<Payload>[]) {
    this.#items.value = value;
  }

  enqueue(payload: Payload, { attachments = [], reply, before = [] }: OutgoingContext = {}): void {
    const createdAt = Date.now();
    this.items = [
      ...this.items,
      {
        localId: newId(),
        payload,
        attachments,
        reply,
        createdAt,
        seen: new Set(before.map(({ id }) => id)),
        since: before.length
          ? before.reduce((newest, message) => Math.max(newest, message.createdAt), 0)
          : createdAt - CLOCK_SLACK_MS,
        state: 'queued',
        error: ''
      }
    ];
    void this.#drain();
  }

  /** Sends a failed message again, after the ones already waiting; the server still stores it once. */
  retry(localId: string): void {
    const item = this.items.find((entry) => entry.localId === localId);
    if (!item || item.state !== 'failed') return;
    this.items = [...this.items.filter((entry) => entry.localId !== localId), { ...item, state: 'queued', error: '' }];
    void this.#drain();
  }

  /** Drops a failed message. One on its way cannot be called back. */
  discard(localId: string): void {
    this.items = this.items.filter((entry) => entry.localId !== localId || entry.state !== 'failed');
  }

  async #drain(): Promise<void> {
    if (this.#draining) return;
    this.#draining = true;
    try {
      for (;;) {
        const next = this.items.find((entry) => entry.state === 'queued');
        if (!next) return;
        this.#set(next.localId, { state: 'sending' });
        try {
          // The local id is the idempotency key: a retry is the same message.
          const message = await this.#options.deliver(next.payload, next.localId);
          this.items = this.items.filter((entry) => entry.localId !== next.localId);
          // This copy is spoken for: it cannot hide another with the same words.
          for (const entry of this.items) entry.seen.add(message.id);
          markInstallEarned();
          this.#options.onSent(message);
        } catch (error) {
          this.#set(next.localId, {
            state: 'failed',
            error: () =>
              error instanceof Error && error.message ? currentErrorMessage(error) : t('Не удалось отправить')
          });
        }
      }
    } finally {
      this.#draining = false;
    }
  }

  #set(localId: string, change: Omit<Partial<Outgoing<Payload>>, 'error'> & { error?: string | (() => string) }): void {
    const { error, ...fields } = change;
    this.items = this.items.map((entry) =>
      entry.localId === localId
        ? {
            ...entry,
            ...fields,
            get error() {
              return typeof error === 'function' ? error() : (error ?? entry.error);
            }
          }
        : entry
    );
  }
}
