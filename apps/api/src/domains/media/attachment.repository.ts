import crypto from 'node:crypto';
import { sql, type Selectable } from 'kysely';
import type pg from 'pg';
import type { Connectable } from '../../platform/db/connectable.ts';
import { kyselyOn, type Database, type DatabaseTransaction } from '../../platform/db/kysely.ts';
import { DomainError } from '../../platform/http/domain-error.ts';
import type { MessageAttachments } from '../../platform/db/schema.ts';
import { isArray, isRecord } from '@voiceroom/shared/guards';
import { IMAGE_MIME } from './image-input.policy.ts';

type QueryClient = Pick<pg.PoolClient, 'query'>;
type AttachmentPool = QueryClient & Connectable;
type Client = QueryClient | null | undefined;

export type AttachmentContext = 'room' | 'dm';
export type AttachmentState = 'uploading' | 'processing' | 'ready' | 'failed' | 'deleted';

type AttachmentRow = Selectable<MessageAttachments>;

export type Attachment = Readonly<{
  id: string;
  ownerId: string;
  context: AttachmentContext;
  state: 'pending' | Exclude<AttachmentState, 'uploading'>;
  internalState: AttachmentState;
  clientRequestId: string | null;
  reservedBytes: number | null;
  reservationExpiresAt: Date | null;
  mimeType: string | null;
  originalBytes: number | null;
  processedBytes: number | null;
  previewBytes: number | null;
  width: number | null;
  height: number | null;
  storageKeys: Readonly<{ original: string | null; processed: string | null; preview: string | null }>;
  roomMessageId: string | null;
  directMessageId: string | null;
  order: number;
  failureCode: string | null;
  metadata: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date | string;
  uploadedAt: Date | null;
  readyAt: Date | null;
  failedAt: Date | null;
  boundAt: Date | null;
  listenedAt: Date | null;
  deletedAt: Date | null;
}>;

export type AttachmentDraft = {
  id?: string;
  ownerId: unknown;
  context: unknown;
  clientRequestId?: unknown;
  reservedBytes?: number | null;
  reservationExpiresAt?: Date | null;
  metadata?: unknown;
};

const CONTEXTS = new Set<string>(['room', 'dm']);
const STATES: ReadonlySet<string> = new Set<AttachmentState>(['uploading', 'processing', 'ready', 'failed', 'deleted']);
// The table's CHECK constraints keep both columns to these values.
const isState = (value: string): value is AttachmentState => STATES.has(value);
const IMAGE_MIME_TYPES = new Set<string>(Object.values(IMAGE_MIME));
// Uploads that never finished, failures, and ready files nobody sent.
const CLEANUP_CANDIDATE_PREDICATE = sql<boolean>`(
  (state = 'uploading' AND updated_at <= current_timestamp - interval '1 hour') OR
  (state = 'failed' AND updated_at <= current_timestamp - interval '1 hour') OR
  (state = 'ready' AND bound_at IS NULL AND updated_at <= current_timestamp - interval '24 hours')
)`;
const now = sql<Date>`current_timestamp`;

function requiredText(value: unknown, name: string, max = 256): string {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!normalized || normalized.length > max) throw new TypeError(`Invalid ${name}`);
  return normalized;
}

function mapAttachment(row: AttachmentRow | null | undefined): Attachment | null {
  return row ? attachmentFromRow(row) : null;
}

function attachmentFromRow(row: AttachmentRow): Attachment {
  const state = isState(row.state) ? row.state : 'failed';
  return Object.freeze({
    id: row.id,
    ownerId: row.owner_id,
    context: row.context === 'dm' ? 'dm' : 'room',
    state: state === 'uploading' ? 'pending' : state,
    internalState: state,
    clientRequestId: row.client_request_id,
    reservedBytes: row.reserved_bytes == null ? null : Number(row.reserved_bytes),
    reservationExpiresAt: row.reservation_expires_at,
    mimeType: row.mime_type,
    originalBytes: row.original_bytes == null ? null : Number(row.original_bytes),
    processedBytes: row.processed_bytes == null ? null : Number(row.processed_bytes),
    previewBytes: row.preview_bytes == null ? null : Number(row.preview_bytes),
    width: row.width,
    height: row.height,
    storageKeys: Object.freeze({
      original: row.original_storage_key,
      processed: row.processed_storage_key,
      preview: row.preview_storage_key
    }),
    roomMessageId: row.room_message_id,
    directMessageId: row.direct_message_id,
    order: row.attachment_order ?? 0,
    failureCode: row.failure_code,
    metadata: isRecord(row.metadata) ? row.metadata : {},
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    uploadedAt: row.uploaded_at,
    readyAt: row.ready_at,
    failedAt: row.failed_at,
    boundAt: row.bound_at,
    listenedAt: row.listened_at,
    deletedAt: row.deleted_at
  });
}

function createAttachmentRepository({ pool: base }: { pool: AttachmentPool }) {
  const on = (client: Client): Database => kyselyOn(client && typeof client.query === 'function' ? client : base);
  const rows = (query: Promise<AttachmentRow[]>) => query.then((found) => found.map(attachmentFromRow));
  const row = (query: Promise<AttachmentRow | undefined>) => query.then(mapAttachment);

  async function createDraft(
    {
      id = crypto.randomUUID(),
      ownerId,
      context,
      clientRequestId = null,
      reservedBytes = null,
      reservationExpiresAt = null,
      metadata = {}
    }: AttachmentDraft,
    client?: Client
  ): Promise<Attachment | null> {
    const normalizedContext = requiredText(context, 'attachment context', 8);
    if (!CONTEXTS.has(normalizedContext)) throw new TypeError('Invalid attachment context');
    return row(
      on(client)
        .insertInto('message_attachments')
        .values({
          id,
          owner_id: requiredText(ownerId, 'attachment owner', 36),
          context: normalizedContext,
          client_request_id: clientRequestId == null ? null : requiredText(clientRequestId, 'client request id', 128),
          reserved_bytes: reservedBytes,
          reservation_expires_at: reservationExpiresAt,
          metadata: JSON.stringify(metadata ?? {})
        })
        // A retried draft (same client request) answers with the one already made.
        .onConflict((oc) =>
          oc
            .columns(['owner_id', 'context', 'client_request_id'])
            .where('client_request_id', 'is not', null)
            .doUpdateSet((eb) => ({ client_request_id: eb.ref('excluded.client_request_id') }))
        )
        .returningAll()
        .executeTakeFirst()
    );
  }

  async function findById(
    id: string,
    { forUpdate = false, client }: { forUpdate?: boolean; client?: Client } = {}
  ): Promise<Attachment | null> {
    const query = on(client).selectFrom('message_attachments').selectAll().where('id', '=', id);
    return row((forUpdate ? query.forUpdate() : query).executeTakeFirst());
  }

  async function listOwnerDrafts(
    ownerId: string,
    context: string,
    { limit = 20, client }: { limit?: unknown; client?: Client } = {}
  ): Promise<Attachment[]> {
    return rows(
      on(client)
        .selectFrom('message_attachments')
        .selectAll()
        .where('owner_id', '=', ownerId)
        .where('context', '=', context)
        .where('bound_at', 'is', null)
        .where('deleted_at', 'is', null)
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')
        .limit(Math.max(1, Math.min(Number(limit) || 20, 100)))
        .execute()
    );
  }

  async function findByClientRequest(
    ownerId: string,
    context: string,
    clientRequestId: string,
    { client }: { client?: Client } = {}
  ): Promise<Attachment | null> {
    return row(
      on(client)
        .selectFrom('message_attachments')
        .selectAll()
        .where('owner_id', '=', ownerId)
        .where('context', '=', context)
        .where('client_request_id', '=', clientRequestId)
        .executeTakeFirst()
    );
  }

  async function markUploaded(
    id: string,
    {
      mimeType,
      bytes,
      width,
      height,
      originalStorageKey,
      originalName
    }: {
      mimeType: string;
      bytes: number;
      width: number;
      height: number;
      originalStorageKey: string;
      originalName?: string | undefined;
    },
    client?: Client
  ): Promise<Attachment | null> {
    if (!IMAGE_MIME_TYPES.has(mimeType)) throw new TypeError('Invalid attachment MIME type');
    return row(
      on(client)
        .updateTable('message_attachments')
        .set({
          state: 'processing',
          mime_type: mimeType,
          original_bytes: bytes,
          width,
          height,
          original_storage_key: requiredText(originalStorageKey, 'original storage key', 512),
          ...(originalName && { metadata: sql`metadata || jsonb_build_object('originalName', ${originalName}::text)` }),
          uploaded_at: now,
          failure_code: null,
          failed_at: null,
          reserved_bytes: null,
          reservation_expires_at: null,
          updated_at: now
        })
        .where('id', '=', id)
        .where('state', '=', 'uploading')
        .where('bound_at', 'is', null)
        .returningAll()
        .executeTakeFirst()
    );
  }

  // A file has nothing to process: it is accepted and made ready in
  // the caller's transaction (the state trigger allows only uploading →
  // processing → ready), so it never waits for the media worker.
  async function markFileReady(
    id: string,
    {
      bytes,
      originalStorageKey,
      originalName,
      mimeType
    }: {
      bytes: number;
      originalStorageKey: string;
      originalName: string;
      mimeType: string;
    },
    trx: DatabaseTransaction
  ): Promise<Attachment | null> {
    const key = requiredText(originalStorageKey, 'original storage key', 512);
    const name = requiredText(originalName, 'file name', 255);
    const accepted = await trx
      .updateTable('message_attachments')
      .set({
        state: 'processing',
        mime_type: mimeType,
        original_bytes: bytes,
        width: null,
        height: null,
        original_storage_key: key,
        metadata: sql`metadata || jsonb_build_object('originalName', ${name}::text)`,
        uploaded_at: now,
        failure_code: null,
        failed_at: null,
        reserved_bytes: null,
        reservation_expires_at: null,
        updated_at: now
      })
      .where('id', '=', id)
      .where('state', '=', 'uploading')
      .where('bound_at', 'is', null)
      .returning('id')
      .executeTakeFirst();
    if (!accepted) return null;
    return row(
      trx
        .updateTable('message_attachments')
        .set({ state: 'ready', ready_at: now, updated_at: now })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirst()
    );
  }

  async function retryProcessing(id: string, client?: Client): Promise<Attachment | null> {
    return row(
      on(client)
        .updateTable('message_attachments')
        .set({ state: 'processing', failure_code: null, failed_at: null, updated_at: now })
        .where('id', '=', id)
        .where('state', '=', 'failed')
        .where('bound_at', 'is', null)
        .where('original_storage_key', 'is not', null)
        .returningAll()
        .executeTakeFirst()
    );
  }

  async function markReady(
    id: string,
    {
      processedStorageKey,
      previewStorageKey,
      processedBytes,
      previewBytes
    }: { processedStorageKey: string; previewStorageKey: string; processedBytes: number; previewBytes: number },
    client?: Client
  ): Promise<Attachment | null> {
    const processed = requiredText(processedStorageKey, 'processed storage key', 512);
    const preview = requiredText(previewStorageKey, 'preview storage key', 512);
    return row(
      on(client)
        .updateTable('message_attachments')
        .set({
          state: 'ready',
          processed_storage_key: processed,
          preview_storage_key: preview,
          processed_bytes: processedBytes,
          preview_bytes: previewBytes,
          ready_at: now,
          failure_code: null,
          failed_at: null,
          updated_at: now
        })
        .where('id', '=', id)
        .where('state', '=', 'processing')
        .returningAll()
        .executeTakeFirst()
    );
  }

  async function markFailed(id: string, failureCode: unknown, client?: Client): Promise<Attachment | null> {
    const code = requiredText(failureCode, 'failure code', 64);
    return row(
      on(client)
        .updateTable('message_attachments')
        .set({
          state: 'failed',
          failure_code: code,
          failed_at: now,
          ready_at: null,
          reserved_bytes: null,
          reservation_expires_at: null,
          updated_at: now
        })
        .where('id', '=', id)
        .where('state', 'in', ['uploading', 'processing', 'ready'])
        .returningAll()
        .executeTakeFirst()
    );
  }

  async function markDeleted(id: string, client?: Client): Promise<Attachment | null> {
    const deleted = await row(
      on(client)
        .updateTable('message_attachments')
        .set({ state: 'deleted', deleted_at: now, updated_at: now })
        .where('id', '=', id)
        .where('state', '<>', 'deleted')
        .returningAll()
        .executeTakeFirst()
    );
    return deleted ?? findById(id, { client });
  }

  // Binds every requested ready draft of the owner to one message, in the
  // requested order, or none of them. Diagnostics and chat files have separate gates.
  async function bindReady(
    {
      ownerId,
      context,
      messageId,
      attachmentIds,
      allowDiagnostics = false
    }: {
      ownerId: string;
      context: string;
      messageId: string;
      attachmentIds: unknown;
      allowDiagnostics?: boolean;
    },
    client?: Client
  ): Promise<Attachment[]> {
    if (!isArray(attachmentIds) || attachmentIds.length < 1 || attachmentIds.length > 4) {
      throw new TypeError('Between one and four attachment ids are required');
    }
    if (new Set(attachmentIds).size !== attachmentIds.length) {
      throw new TypeError('Attachment ids must be unique');
    }
    const ids = attachmentIds.filter((id): id is string => typeof id === 'string');
    if (ids.length !== attachmentIds.length) throw new TypeError('Attachment ids must be strings');
    const messageColumn = context === 'room' ? 'room_message_id' : context === 'dm' ? 'direct_message_id' : null;
    if (!messageColumn) throw new TypeError('Invalid attachment context');
    if (!allowDiagnostics) {
      const file = await on(client)
        .selectFrom('message_attachments')
        .select('id')
        .where('id', 'in', ids)
        .where('owner_id', '=', ownerId)
        .where(sql`metadata->>'kind'`, '=', 'diagnostics')
        .limit(1)
        .executeTakeFirst();
      if (file) {
        throw new DomainError(
          'media_diagnostics_official_only',
          403,
          'A diagnostics file can only be sent to the VoiceRoom account'
        );
      }
    }
    if (ids.length > 1) {
      const voice = await on(client)
        .selectFrom('message_attachments')
        .select('id')
        .where('id', 'in', ids)
        .where('owner_id', '=', ownerId)
        .where(sql<boolean>`metadata->'voice' IS NOT NULL`)
        .limit(1)
        .executeTakeFirst();
      if (voice) throw new DomainError('invalid_attachments', 400, 'A voice message cannot carry other attachments');
    }
    const result = await sql<AttachmentRow>`
      WITH requested AS MATERIALIZED (
        SELECT id::uuid, ordinality - 1 AS attachment_order
        FROM unnest(${ids}::text[]) WITH ORDINALITY AS requested(id, ordinality)
      ), candidates AS MATERIALIZED (
        SELECT attachment.id, requested.attachment_order
        FROM message_attachments AS attachment
        JOIN requested ON requested.id = attachment.id
        WHERE attachment.owner_id = ${ownerId} AND attachment.context = ${context}
          AND attachment.state = 'ready' AND attachment.bound_at IS NULL
          AND (${allowDiagnostics} OR (attachment.metadata->>'kind') IS DISTINCT FROM 'diagnostics')
        FOR UPDATE OF attachment
      )
      UPDATE message_attachments AS attachment
      SET ${sql.ref(messageColumn)} = ${messageId}, attachment_order = candidates.attachment_order,
          bound_at = current_timestamp, updated_at = current_timestamp,
          -- A draft older than the column carries the migration's backfill; a new message is unlistened.
          listened_at = NULL
      FROM candidates
      WHERE attachment.id = candidates.id
        AND (SELECT count(*) FROM candidates) = (SELECT count(*) FROM requested)
      RETURNING attachment.*`.execute(on(client));
    if (result.rows.length !== ids.length) {
      throw new DomainError('invalid_attachments', 400, 'One or more attachments cannot be bound');
    }
    return result.rows.map(attachmentFromRow).sort((left, right) => left.order - right.order);
  }

  /** Records the first listen; false when it was already recorded or the attachment is deleted. */
  async function markListened(id: string, client?: Client): Promise<boolean> {
    const marked = await on(client)
      .updateTable('message_attachments')
      .set({ listened_at: now })
      .where('id', '=', id)
      .where('listened_at', 'is', null)
      .where('deleted_at', 'is', null)
      .returning('id')
      .executeTakeFirst();
    return Boolean(marked);
  }

  async function listForMessage(
    context: string,
    messageId: string,
    { client }: { client?: Client } = {}
  ): Promise<Attachment[]> {
    const column = context === 'room' ? 'room_message_id' : context === 'dm' ? 'direct_message_id' : null;
    if (!column) throw new TypeError('Invalid attachment context');
    return rows(
      on(client)
        .selectFrom('message_attachments')
        .selectAll()
        .where(column, '=', messageId)
        .orderBy('attachment_order', 'asc')
        .execute()
    );
  }

  /** The attachments of several messages in one query, by message id. */
  async function listForMessages(
    context: string,
    messageIds: string[],
    { client }: { client?: Client } = {}
  ): Promise<Map<string, Attachment[]>> {
    const column = context === 'room' ? 'room_message_id' : context === 'dm' ? 'direct_message_id' : null;
    if (!column) throw new TypeError('Invalid attachment context');
    const byMessage = new Map<string, Attachment[]>();
    if (messageIds.length === 0) return byMessage;
    const attachments = await rows(
      on(client)
        .selectFrom('message_attachments')
        .selectAll()
        .where(column, 'in', messageIds)
        .orderBy('attachment_order', 'asc')
        .execute()
    );
    for (const attachment of attachments) {
      // Set on every row the query matched.
      const messageId = context === 'room' ? attachment.roomMessageId : attachment.directMessageId;
      if (!messageId) continue;
      const list = byMessage.get(messageId);
      if (list) list.push(attachment);
      else byMessage.set(messageId, [attachment]);
    }
    return byMessage;
  }

  async function listCleanupCandidates({ limit = 500, client }: { limit?: unknown; client?: Client } = {}): Promise<
    Attachment[]
  > {
    return rows(
      on(client)
        .selectFrom('message_attachments')
        .selectAll()
        .where((eb) =>
          eb.or([
            CLEANUP_CANDIDATE_PREDICATE,
            sql<boolean>`(state = 'deleted' AND updated_at <= current_timestamp - interval '1 hour')`
          ])
        )
        .orderBy('updated_at', 'asc')
        .orderBy('id', 'asc')
        .limit(Math.max(1, Math.min(Number(limit) || 500, 500)))
        .execute()
    );
  }

  // Marks a cleanup candidate deleted; one already deleted over an hour ago
  // counts as done, so a retried cleanup still removes its files.
  async function markCleanupDeleted(id: string, client?: Client): Promise<Attachment | null> {
    const deleted = await row(
      on(client)
        .updateTable('message_attachments')
        .set({ state: 'deleted', deleted_at: now, updated_at: now })
        .where('id', '=', id)
        .where(CLEANUP_CANDIDATE_PREDICATE)
        .returningAll()
        .executeTakeFirst()
    );
    if (deleted) return deleted;
    const current = await findById(id, { client });
    return current?.internalState === 'deleted' && new Date(current.updatedAt).getTime() <= Date.now() - 60 * 60 * 1000
      ? current
      : null;
  }

  async function listStorageKeys({
    afterId = null,
    limit = 500,
    client
  }: { afterId?: string | null; limit?: unknown; client?: Client } = {}): Promise<{ id: string; keys: string[] }[]> {
    let query = on(client)
      .selectFrom('message_attachments')
      .select(['id', 'original_storage_key', 'processed_storage_key', 'preview_storage_key'])
      .orderBy('id', 'asc')
      .limit(Math.max(1, Math.min(Number(limit) || 500, 2_000)));
    if (afterId) query = query.where(sql<boolean>`id > ${afterId}::uuid`);
    const found = await query.execute();
    return found.map((entry) => ({
      id: entry.id,
      keys: [entry.original_storage_key, entry.processed_storage_key, entry.preview_storage_key].filter(
        (key): key is string => Boolean(key)
      )
    }));
  }

  async function listProcessingWithoutActiveJob({
    limit = 500,
    client
  }: { limit?: unknown; client?: Client } = {}): Promise<Attachment[]> {
    return rows(
      on(client)
        .selectFrom('message_attachments as attachment')
        .selectAll('attachment')
        .where('attachment.state', '=', 'processing')
        .where(sql<boolean>`(attachment.metadata->>'kind') IS DISTINCT FROM 'file'`)
        .where(sql<boolean>`(attachment.metadata->>'kind') IS DISTINCT FROM 'diagnostics'`)
        .where((eb) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom('media_processing_jobs as job')
                .select('job.id')
                .whereRef('job.attachment_id', '=', 'attachment.id')
                .where('job.kind', '=', 'process')
                .where('job.state', 'in', ['pending', 'processing'])
            )
          )
        )
        .orderBy('attachment.updated_at', 'asc')
        .orderBy('attachment.id', 'asc')
        .limit(Math.max(1, Math.min(Number(limit) || 500, 500)))
        .execute()
    );
  }

  async function markUnavailable(
    id: string,
    failureCode: string = 'media_missing',
    client?: Client
  ): Promise<Attachment | null> {
    return markFailed(id, failureCode, client);
  }

  async function clearPhysicalData(id: string, client?: Client): Promise<Attachment | null> {
    return row(
      on(client)
        .updateTable('message_attachments')
        .set({
          original_storage_key: null,
          processed_storage_key: null,
          preview_storage_key: null,
          original_bytes: null,
          processed_bytes: null,
          preview_bytes: null,
          reserved_bytes: null,
          reservation_expires_at: null,
          updated_at: now
        })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirst()
    );
  }

  // What an owner holds now: drafts still uploading count their reservation,
  // accepted files their original size.
  async function quotaUsage(
    ownerId: string,
    { since = new Date(Date.now() - 10 * 60 * 1000), client }: { since?: Date; client?: Client } = {}
  ): Promise<Readonly<{ pendingCount: number; recentCount: number; usedBytes: number }>> {
    const usage = await on(client)
      .selectFrom('message_attachments')
      .select([
        sql<number>`count(*) FILTER (WHERE state = 'uploading')::integer`.as('pending_count'),
        sql<number>`count(*) FILTER (WHERE created_at >= ${since})::integer`.as('recent_count'),
        sql<string>`COALESCE(sum(CASE
          WHEN state = 'uploading' THEN reserved_bytes
          WHEN state IN ('processing', 'ready') THEN original_bytes
          ELSE 0 END), 0)::bigint`.as('used_bytes')
      ])
      .where('owner_id', '=', ownerId)
      .executeTakeFirst();
    return Object.freeze({
      pendingCount: Number(usage?.pending_count || 0),
      recentCount: Number(usage?.recent_count || 0),
      usedBytes: Number(usage?.used_bytes || 0)
    });
  }

  async function lockOwner(ownerId: string, client: QueryClient): Promise<void> {
    await sql`SELECT pg_advisory_xact_lock(hashtext(${`media-quota:${ownerId}`}))`.execute(kyselyOn(client));
  }

  // A session-level lock held on one connection for the whole operation, so
  // two uploads of one attachment never write its files at the same time.
  async function withAttachmentLock<T>(id: string, operation: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await base.connect();
    const key = `media-upload:${id}`;
    try {
      await sql`SELECT pg_advisory_lock(hashtext(${key}))`.execute(kyselyOn(client));
      return await operation(client);
    } finally {
      // A connection that failed to unlock still holds the session lock, so it
      // is released as broken (pg then destroys it) instead of going back to the pool.
      const unlocked = await sql`SELECT pg_advisory_unlock(hashtext(${key}))`.execute(kyselyOn(client)).then(
        () => true,
        () => false
      );
      client.release(!unlocked);
    }
  }

  return Object.freeze({
    bindReady,
    clearPhysicalData,
    createDraft,
    findByClientRequest,
    findById,
    listCleanupCandidates,
    listForMessage,
    listForMessages,
    listOwnerDrafts,
    listProcessingWithoutActiveJob,
    listStorageKeys,
    lockOwner,
    markDeleted,
    markCleanupDeleted,
    markFailed,
    markFileReady,
    markListened,
    markReady,
    markUploaded,
    markUnavailable,
    quotaUsage,
    retryProcessing,
    withAttachmentLock
  });
}

export type AttachmentRepository = ReturnType<typeof createAttachmentRepository>;

export { createAttachmentRepository, mapAttachment };
