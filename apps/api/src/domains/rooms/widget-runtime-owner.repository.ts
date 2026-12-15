// One widget owner per process role. Main traffic never depends on this authority.
import crypto from 'node:crypto';
import type pg from 'pg';
import { LOG_EVENTS } from '../../lib/log-events.ts';
import type { Logger } from '../../platform/types.ts';
export const WIDGET_OWNER_NAMESPACE = 870113;
export type WidgetOwnerRole = 'api' | 'gate';
/** A process that cannot confirm its row within this time stops serving widgets. */
const CONFIRMATION_TIMEOUT_MS = 5_000;
/**
 * How long a row whose database session has ended is left to its owner. A live
 * process confirms its row every second, so it has cut its widgets well before.
 */
const TAKEOVER_GRACE_MS = 15_000;
const ACQUIRE_RETRY_MS = 1_000;
export const widgetOwnerLockId = (role: WidgetOwnerRole): number => (role === 'api' ? 1 : 2);
interface OwnerState {
  enabled: boolean;
  generation: string;
  owner_id: string | null;
}
export function createWidgetRuntimeOwner({
  pool,
  role,
  quiesce,
  lost,
  logger,
  now = Date.now,
  takeoverGraceMs = TAKEOVER_GRACE_MS,
  confirmationTimeoutMs = CONFIRMATION_TIMEOUT_MS
}: {
  pool: pg.Pool;
  role: WidgetOwnerRole;
  quiesce: () => Promise<boolean>;
  lost: () => void;
  logger?: Pick<Logger, 'warn'>;
  now?: () => number;
  takeoverGraceMs?: number;
  confirmationTimeoutMs?: number;
}) {
  let client: pg.PoolClient | null = null;
  let valid = false;
  let enabled = false;
  let stopping = false;
  /** This process has served widgets before, so it has to quiesce them before it claims the row again. */
  let served = false;
  let predecessor: { ownerId: string; since: number } | null = null;
  let acquiring: Promise<boolean> | null = null;
  let nextAttemptAt = 0;
  const id = crypto.randomUUID();
  function invalidate() {
    if (!valid) return;
    valid = false;
    enabled = false;
    lost();
  }
  /** Gives up a connection that failed or no longer proves ownership. Ending it also frees the advisory lock. */
  function drop(opened: pg.PoolClient) {
    if (client !== opened) return;
    client = null;
    predecessor = null;
    invalidate();
    opened.release(true);
  }
  async function state(): Promise<OwnerState | null> {
    const opened = client;
    if (!valid || !opened) return null;
    try {
      const query = {
        text: `SELECT a.widget_admission_enabled AS enabled,a.recovery_generation::text AS generation,o.owner_id FROM widget_boundary_activation a JOIN widget_runtime_owners o ON o.role=$1 WHERE a.singleton`,
        values: [role],
        query_timeout: confirmationTimeoutMs
      };
      const result = await opened.query<OwnerState>(query);
      const row = result.rows[0];
      if (!valid || !row || row.owner_id !== id) {
        drop(opened);
        return null;
      }
      enabled = row.enabled;
      return row;
    } catch (error) {
      drop(opened);
      throw error;
    }
  }
  async function acknowledge(): Promise<void> {
    const current = await state();
    if (!current || current.enabled) return;
    if (!(await quiesce()) || !valid || !client) return;
    await client.query(
      `UPDATE widget_runtime_owners SET acknowledged_generation=$1 WHERE role=$2 AND owner_id=$3 AND EXISTS(SELECT 1 FROM widget_boundary_activation WHERE singleton AND NOT widget_admission_enabled AND recovery_generation=$1)`,
      [current.generation, role, id]
    );
  }
  async function lockSession(): Promise<pg.PoolClient | null> {
    const opened = await pool.connect();
    const gone = () => drop(opened);
    opened.on('error', gone);
    opened.on('end', gone);
    let locked: boolean;
    try {
      const lock = await opened.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1,$2) AS locked', [
        WIDGET_OWNER_NAMESPACE,
        widgetOwnerLockId(role)
      ]);
      locked = lock.rows[0]?.locked === true;
    } catch (error) {
      opened.release(true);
      throw error;
    }
    if (locked) return opened;
    opened.off('error', gone);
    opened.off('end', gone);
    opened.release();
    return null;
  }
  async function claim(): Promise<boolean> {
    client ??= await lockSession();
    const opened = client;
    if (!opened) return false;
    try {
      const { rows } = await opened.query<{ owner_id: string | null }>(
        'SELECT owner_id FROM widget_runtime_owners WHERE role=$1',
        [role]
      );
      const ownerId = rows[0]?.owner_id ?? null;
      if (ownerId !== null) {
        // The lock proves that the database session of this owner has ended, not that
        // its process did. The grace covers a process that still has to notice it.
        if (predecessor?.ownerId !== ownerId) predecessor = { ownerId, since: now() };
        if (now() - predecessor.since < takeoverGraceMs) return false;
      }
      if (served && !(await quiesce())) return false;
      if (stopping || client !== opened) return false;
      const claimed = await opened.query<{ role: WidgetOwnerRole }>(
        `UPDATE widget_runtime_owners SET owner_id=$1,backend_pid=pg_backend_pid(),acknowledged_generation=NULL WHERE role=$2 AND owner_id IS NOT DISTINCT FROM $3 RETURNING role`,
        [id, role, ownerId]
      );
      if (claimed.rowCount !== 1 || client !== opened) return false;
      predecessor = null;
      valid = true;
      served = true;
      if (ownerId !== null)
        logger?.warn(
          { evt: LOG_EVENTS.WIDGET_OWNER_TAKEN_OVER, role },
          'took over widgets from an owner that ended without releasing them'
        );
      await acknowledge();
      return valid;
    } catch (error) {
      drop(opened);
      throw error;
    }
  }
  /** Becomes the owner, or keeps trying on the following ticks. */
  async function start(): Promise<boolean> {
    if (valid || stopping) return valid;
    nextAttemptAt = now() + ACQUIRE_RETRY_MS;
    acquiring ??= claim().finally(() => {
      acquiring = null;
    });
    return acquiring;
  }
  async function tick(): Promise<void> {
    if (valid) await acknowledge();
    else if (now() >= nextAttemptAt) await start();
  }
  async function capture(): Promise<string | null> {
    const current = await state();
    return current?.enabled ? current.generation : null;
  }
  async function allows(generation: string): Promise<boolean> {
    const current = await state();
    return Boolean(current?.enabled && current.generation === generation);
  }
  async function stop(handoff = false): Promise<void> {
    if (stopping) return;
    stopping = true;
    await acquiring?.catch(() => undefined);
    const opened = client;
    try {
      // A planned API restart has already closed the control sockets. Release
      // ownership only while admission is still enabled. Recovery and gate
      // shutdown always run the full quiescence path.
      if (valid && opened && handoff && role === 'api') {
        const released = await opened.query<Record<string, never>>(
          `UPDATE widget_runtime_owners SET owner_id=NULL,backend_pid=NULL,acknowledged_generation=NULL
           WHERE role=$1 AND owner_id=$2 AND EXISTS (
             SELECT 1 FROM widget_boundary_activation WHERE singleton AND widget_admission_enabled
           )`,
          [role, id]
        );
        if (released.rowCount === 1) return;
      }
      if (valid && opened && (await quiesce()))
        await opened.query(
          'UPDATE widget_runtime_owners SET owner_id=NULL,backend_pid=NULL,acknowledged_generation=NULL WHERE role=$1 AND owner_id=$2',
          [role, id]
        );
    } finally {
      const canUnlock = valid;
      // A connection lost meanwhile has already been given up.
      const held = opened !== null && client === opened;
      invalidate();
      client = null;
      if (held) {
        try {
          if (canUnlock)
            await opened.query('SELECT pg_advisory_unlock($1,$2)', [WIDGET_OWNER_NAMESPACE, widgetOwnerLockId(role)]);
        } finally {
          opened.release(true);
        }
      }
    }
  }
  return { start, tick, capture, allows, stop, valid: () => valid, localEnabled: () => valid && enabled, id, role };
}
export type WidgetRuntimeOwner = ReturnType<typeof createWidgetRuntimeOwner>;
