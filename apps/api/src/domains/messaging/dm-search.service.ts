// Search over the viewer's direct messages and the photos of one conversation.

import {
  DM_MEDIA_PAGE_SIZE,
  DM_SEARCH_PAGE_SIZE,
  type DirectMediaPage,
  type DirectSearchPage
} from '@voiceroom/shared/contracts/messages';
import type { CursorCodec } from '../../platform/cursor-codec.ts';
import { DomainError } from '../../platform/http/domain-error.ts';
import { dmMediaCursorScope, dmSearchCursorScope } from './cursor-scopes.ts';
import { DmHistoryForbidden, type DmHistoryRepository } from './dm-history.service.ts';
import type { DmSearchRepository, MediaAnchor } from './dm-search.repository.ts';
import { searchSnippet, searchTerm } from './dm-search.policy.ts';
import { cleanUuid } from './message-input.ts';
import { publicAttachment } from './message-projection.ts';

const threadNotFound = () => new DomainError('thread_not_found', 404, 'Thread not found');

// A photo's place is its message and its order in it; the cursor's id holds both.
function mediaAnchor(tuple: { createdAtMicros: string; id: string }): MediaAnchor {
  const separator = tuple.id.lastIndexOf('#');
  const order = Number(tuple.id.slice(separator + 1));
  if (separator < 1 || !Number.isInteger(order)) throw new DomainError('invalid_cursor', 400, 'Invalid cursor');
  return { createdAtMicros: tuple.createdAtMicros, id: tuple.id.slice(0, separator), order };
}

function createDmSearchService({
  repository,
  access,
  cursorCodec
}: {
  repository: DmSearchRepository;
  /** History's own rule for who may read a thread. */
  access: Pick<DmHistoryRepository, 'threadAccess'>;
  cursorCodec: Pick<CursorCodec, 'encode' | 'decode'>;
}) {
  async function search({
    userId,
    q,
    cursor,
    peerId
  }: {
    userId: string;
    q?: string | undefined;
    cursor?: string | undefined;
    peerId?: string | undefined;
  }): Promise<Omit<DirectSearchPage, 'ok'>> {
    const term = searchTerm(q);
    if (!term) throw new DomainError('invalid_request', 400, 'The search term must have 2 to 100 characters');
    const peer = peerId === undefined ? null : cleanUuid(peerId);
    if (peer === '' || peer === userId) throw threadNotFound();
    const scope = dmSearchCursorScope(userId, peer, term);
    const anchor = cursor === undefined ? null : cursorCodec.decode(cursor, scope);
    const rows = await repository.search({ userId, peerId: peer, term, anchor, limit: DM_SEARCH_PAGE_SIZE + 1 });
    const page = rows.slice(0, DM_SEARCH_PAGE_SIZE);
    const last = page.at(-1);
    return {
      items: page.map(({ body, createdAtMicros: _micros, ...item }) => ({
        ...item,
        snippet: searchSnippet(body, term)
      })),
      nextCursor:
        rows.length > page.length && last
          ? cursorCodec.encode({ ...scope, tuple: { createdAtMicros: last.createdAtMicros, id: last.messageId } })
          : null
    };
  }

  async function media({
    userId,
    peerId,
    cursor
  }: {
    userId: string;
    peerId: string;
    cursor?: string | undefined;
  }): Promise<Omit<DirectMediaPage, 'ok'>> {
    const peer = cleanUuid(peerId);
    if (!peer || peer === userId) throw threadNotFound();
    if (!(await access.threadAccess({ userId, peerId: peer }))?.canRead) throw new DmHistoryForbidden(undefined);
    const scope = dmMediaCursorScope(userId, peer);
    const anchor = cursor === undefined ? null : mediaAnchor(cursorCodec.decode(cursor, scope));
    const rows = await repository.media({ userId, peerId: peer, anchor, limit: DM_MEDIA_PAGE_SIZE + 1 });
    const page = rows.slice(0, DM_MEDIA_PAGE_SIZE);
    const last = page.at(-1);
    return {
      items: page.map(({ messageId, createdAt, attachment }) => ({
        messageId,
        createdAt,
        attachment: publicAttachment(attachment)
      })),
      nextCursor:
        rows.length > page.length && last
          ? cursorCodec.encode({
              ...scope,
              tuple: { createdAtMicros: last.createdAtMicros, id: `${last.messageId}#${last.attachment.order}` }
            })
          : null
    };
  }

  return { search, media };
}

export type DmSearchService = ReturnType<typeof createDmSearchService>;

export { createDmSearchService };
