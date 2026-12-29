import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Readable } from 'node:stream';
import path from 'node:path';
import { codeOf } from '../../platform/error-code.ts';

export type MediaVariant = 'original' | 'processed' | 'preview';
/** Bytes arriving in pieces: an upload stream, or a list of buffers. */
export type ByteChunks = AsyncIterable<unknown, unknown, undefined> | Iterable<unknown, unknown, undefined>;
type MediaSource = Buffer | Uint8Array | ByteChunks;
/** Bytes already on disk under a temporary name, waiting to become the variant or be dropped. */
export type ReceivedMedia = Readonly<{
  key: string;
  bytes: number;
  commit: () => Promise<void>;
  /** Does nothing after a commit. */
  discard: () => Promise<void>;
}>;

/** A media failure callers tell apart by `code`, with the HTTP status when it has one. */
export class MediaError extends Error {
  declare code: string;
  declare statusCode?: number;

  constructor(code: string, message: string, statusCode?: number) {
    super(message);
    this.code = code;
    if (statusCode !== undefined) this.statusCode = statusCode;
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// Platforms that cannot fsync a directory handle answer with one of these.
const UNSYNCABLE_DIRECTORY_CODES: ReadonlySet<unknown> = new Set(['EINVAL', 'ENOTSUP', 'EPERM']);
const STORAGE_KEY_PATTERN = new RegExp(`^(${UUID_PATTERN.source.slice(1, -1)})/(original|processed|preview)$`);
const TEMPORARY_FILE_PATTERN = /^\.(original|processed|preview)\.[0-9a-f-]{36}\.tmp$/;

function isVariant(value: unknown): value is MediaVariant {
  return value === 'original' || value === 'processed' || value === 'preview';
}

/** One chunk of an upload as a Buffer. */
export function chunkBuffer(chunk: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array || typeof chunk === 'string') return Buffer.from(chunk);
  throw new TypeError('Media contents must be made of bytes');
}

function validateAttachmentId(value: unknown): string {
  const id = typeof value === 'string' ? value.toLowerCase() : '';
  if (!UUID_PATTERN.test(id)) throw new TypeError('Invalid media attachment id');
  return id;
}

function validateVariant(value: unknown): MediaVariant {
  if (!isVariant(value)) throw new TypeError('Invalid media variant');
  return value;
}

function createStorageKey(attachmentId: unknown, variant: unknown): string {
  return `${validateAttachmentId(attachmentId)}/${validateVariant(variant)}`;
}

function parseStorageKey(value: unknown): Readonly<{ attachmentId: string; variant: MediaVariant }> {
  const [, attachmentId, variant] = (typeof value === 'string' && STORAGE_KEY_PATTERN.exec(value)) || [];
  if (attachmentId === undefined || !isVariant(variant)) throw new TypeError('Invalid media storage key');
  return Object.freeze({ attachmentId, variant });
}

function contentChunks(source: MediaSource): ByteChunks {
  return Buffer.isBuffer(source) || source instanceof Uint8Array ? [source] : source;
}

function createMediaStorage({ rootDir }: { rootDir: string }) {
  if (!rootDir.trim()) throw new TypeError('A private media storage directory is required');
  const root = path.resolve(rootDir);
  let canonicalRoot: string | null = null;

  async function assertDirectory(directory: string, expectedRealPath: string): Promise<void> {
    const stat = await fs.promises.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error('Private media namespace contains a non-directory or symbolic link');
    }
    const realPath = await fs.promises.realpath(directory);
    if (realPath !== expectedRealPath) throw new Error('Private media namespace escaped its configured path');
  }

  // Returns the root's real path, which every namespace check compares against.
  async function ensureRoot(): Promise<string> {
    await fs.promises.mkdir(root, { recursive: true, mode: 0o700 });
    const stat = await fs.promises.lstat(root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error('Private media root must be a real directory');
    }
    const realPath = await fs.promises.realpath(root);
    if (canonicalRoot && canonicalRoot !== realPath) {
      throw new Error('Private media root changed while the process was running');
    }
    canonicalRoot = realPath;
    await fs.promises.chmod(root, 0o700);
    return realPath;
  }

  async function ensureAttachmentDirectory(attachmentId: unknown): Promise<string> {
    const id = validateAttachmentId(attachmentId);
    const realRoot = await ensureRoot();
    const directory = path.join(root, id);
    await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 });
    await assertDirectory(directory, path.join(realRoot, id));
    await fs.promises.chmod(directory, 0o700);
    return directory;
  }

  async function existingAttachmentDirectory(attachmentId: unknown): Promise<string | null> {
    const id = validateAttachmentId(attachmentId);
    const realRoot = await ensureRoot();
    const directory = path.join(root, id);
    try {
      await assertDirectory(directory, path.join(realRoot, id));
      return directory;
    } catch (error) {
      if (codeOf(error) === 'ENOENT') return null;
      throw error;
    }
  }

  async function syncDirectory(directory: string): Promise<void> {
    let handle: fs.promises.FileHandle | undefined;
    try {
      handle = await fs.promises.open(directory, fs.constants.O_RDONLY);
      await handle.sync().catch((error: unknown) => {
        // Windows does not permit fsync on directory handles. File data was
        // already synced before rename; retain directory fsync where supported.
        if (!UNSYNCABLE_DIRECTORY_CODES.has(codeOf(error))) throw error;
      });
    } finally {
      await handle?.close();
    }
  }

  async function receive(
    attachmentId: unknown,
    variant: unknown,
    source: MediaSource,
    { maxBytes = Infinity }: { maxBytes?: number } = {}
  ): Promise<ReceivedMedia> {
    const id = validateAttachmentId(attachmentId);
    const normalizedVariant = validateVariant(variant);
    const directory = await ensureAttachmentDirectory(id);
    const destination = path.join(directory, normalizedVariant);
    const temporary = path.join(directory, `.${normalizedVariant}.${crypto.randomUUID()}.tmp`);
    const flags = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0);
    let handle: fs.promises.FileHandle | null | undefined;
    let bytes = 0;
    const discard = async () => {
      await fs.promises.unlink(temporary).catch((error: unknown) => {
        if (codeOf(error) !== 'ENOENT') throw error;
      });
    };
    try {
      handle = await fs.promises.open(temporary, flags, 0o600);
      for await (const value of contentChunks(source)) {
        const chunk = chunkBuffer(value);
        bytes += chunk.length;
        if (bytes > maxBytes) throw new MediaError('MEDIA_TOO_LARGE', 'Media contents exceed the allowed size');
        let offset = 0;
        while (offset < chunk.length) {
          const result = await handle.write(chunk, offset, chunk.length - offset);
          offset += result.bytesWritten;
        }
      }
      await handle.sync();
      await handle.close();
      handle = null;
    } catch (error) {
      await handle?.close().catch(() => {});
      await discard();
      throw error;
    }
    const commit = async () => {
      await fs.promises.rename(temporary, destination);
      await fs.promises.chmod(destination, 0o600);
      await syncDirectory(directory);
    };
    return Object.freeze({ key: createStorageKey(id, normalizedVariant), bytes, commit, discard });
  }

  async function save(
    attachmentId: unknown,
    variant: unknown,
    source: MediaSource,
    options: { maxBytes?: number } = {}
  ): Promise<Readonly<{ key: string; bytes: number }>> {
    const received = await receive(attachmentId, variant, source, options);
    try {
      await received.commit();
    } catch (error) {
      await received.discard();
      throw error;
    }
    return Object.freeze({ key: received.key, bytes: received.bytes });
  }

  /** `bytes` is the whole object's size; `range` limits only what the stream reads. */
  async function openRead(
    attachmentId: unknown,
    variant: unknown,
    range?: Readonly<{ start: number; end: number }>
  ): Promise<Readonly<{ key: string; bytes: number; stream: Readable }>> {
    const directory = await existingAttachmentDirectory(attachmentId);
    if (!directory) throw new MediaError('ENOENT', 'Media object does not exist');
    const file = path.join(directory, validateVariant(variant));
    const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) throw new Error('Media object is not a regular file');
      return Object.freeze({
        key: createStorageKey(attachmentId, variant),
        bytes: stat.size,
        stream: handle.createReadStream({ autoClose: true, ...range })
      });
    } catch (error) {
      await handle.close().catch(() => {});
      throw error;
    }
  }

  async function createReadStream(attachmentId: unknown, variant: unknown): Promise<Readable> {
    return (await openRead(attachmentId, variant)).stream;
  }

  async function remove(attachmentId: unknown, variant: unknown): Promise<boolean> {
    const directory = await existingAttachmentDirectory(attachmentId);
    if (!directory) return false;
    const file = path.join(directory, validateVariant(variant));
    try {
      const stat = await fs.promises.lstat(file);
      if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('Refusing to remove a foreign media object');
      await fs.promises.unlink(file);
      await syncDirectory(directory);
      return true;
    } catch (error) {
      if (codeOf(error) === 'ENOENT') return false;
      throw error;
    }
  }

  async function removeAttachment(attachmentId: unknown): Promise<boolean> {
    const directory = await existingAttachmentDirectory(attachmentId);
    if (!directory) return false;
    const entries = await fs.promises.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const managedName = isVariant(entry.name) || TEMPORARY_FILE_PATTERN.test(entry.name);
      if (!managedName || !entry.isFile() || entry.isSymbolicLink()) {
        throw new Error('Refusing to remove a media namespace containing foreign objects');
      }
    }
    await Promise.all(entries.map((entry) => fs.promises.unlink(path.join(directory, entry.name))));
    await fs.promises.rmdir(directory);
    await syncDirectory(root);
    return true;
  }

  async function listKeys(): Promise<string[]> {
    await ensureRoot();
    const entries = await fs.promises.readdir(root, { withFileTypes: true });
    const keys: string[] = [];
    for (const entry of entries) {
      if (!UUID_PATTERN.test(entry.name)) {
        throw new Error('Private media namespace contains a foreign object');
      }
      if (!entry.isDirectory() || entry.isSymbolicLink()) {
        throw new Error('Private media namespace contains an invalid attachment directory');
      }
      // Gone since the listing above: it holds no keys.
      const directory = await existingAttachmentDirectory(entry.name);
      if (!directory) continue;
      const variants = await fs.promises.readdir(directory, { withFileTypes: true });
      for (const variant of variants) {
        if (isVariant(variant.name) && variant.isFile() && !variant.isSymbolicLink()) {
          keys.push(createStorageKey(entry.name, variant.name));
        } else if (!TEMPORARY_FILE_PATTERN.test(variant.name) || !variant.isFile() || variant.isSymbolicLink()) {
          throw new Error('Private media attachment namespace contains a foreign object');
        }
      }
    }
    return keys.sort();
  }

  async function freeSpace(): Promise<Readonly<{ availableBytes: bigint; freeBytes: bigint; totalBytes: bigint }>> {
    await ensureRoot();
    const stats = await fs.promises.statfs(root, { bigint: true });
    return Object.freeze({
      availableBytes: stats.bavail * stats.bsize,
      freeBytes: stats.bfree * stats.bsize,
      totalBytes: stats.blocks * stats.bsize
    });
  }

  async function removeStaleTemporaryFiles(
    before: Date | number | string,
    { limit = 500 }: { limit?: number } = {}
  ): Promise<string[]> {
    await ensureRoot();
    const cutoff = before instanceof Date ? before.getTime() : Number(before);
    if (!Number.isFinite(cutoff)) throw new TypeError('A temporary media cutoff is required');
    const removed: string[] = [];
    const entries = await fs.promises.readdir(root, { withFileTypes: true });
    for (const entry of entries) {
      if (removed.length >= Math.max(1, Math.min(Number(limit) || 500, 500))) break;
      if (!UUID_PATTERN.test(entry.name) || !entry.isDirectory() || entry.isSymbolicLink()) continue;
      const directory = await existingAttachmentDirectory(entry.name);
      if (!directory) continue;
      const variants = await fs.promises.readdir(directory, { withFileTypes: true });
      for (const variant of variants) {
        if (removed.length >= limit) break;
        if (!TEMPORARY_FILE_PATTERN.test(variant.name) || !variant.isFile() || variant.isSymbolicLink()) continue;
        const file = path.join(directory, variant.name);
        const stat = await fs.promises.lstat(file);
        if (stat.mtimeMs > cutoff) continue;
        await fs.promises.unlink(file);
        removed.push(`${entry.name}/${variant.name}`);
      }
      if (removed.length) await syncDirectory(directory);
    }
    return removed;
  }

  return Object.freeze({
    createReadStream,
    createStorageKey,
    freeSpace,
    listKeys,
    openRead,
    parseStorageKey,
    receive,
    remove,
    removeAttachment,
    removeStaleTemporaryFiles,
    root,
    save
  });
}

export type MediaStorage = ReturnType<typeof createMediaStorage>;

export { createMediaStorage, createStorageKey, parseStorageKey };
