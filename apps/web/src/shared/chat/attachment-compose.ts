import { t } from '@/shared/i18n';
import { currentErrorMessage } from '@/shared/i18n/localized-text';
import { markRaw, ref } from 'vue';
import { isArray } from '@voiceroom/shared/guards';
import {
  CHAT_FILE_MAX_BYTES,
  DIAGNOSTICS_MAX_BYTES,
  DIAGNOSTICS_MIME_TYPE,
  type AttachmentKind
} from '@voiceroom/shared/contracts/media';
import { MAX_ATTACHMENTS } from '@voiceroom/shared/contracts/messages';
import { ApiError } from '../../api/client';
import {
  createAttachmentSlot,
  deleteAttachment,
  getAttachmentStatus,
  retryAttachment,
  uploadAttachmentContent,
  type AttachmentContext,
  type AttachmentDraft
} from '../../api/attachments';
import { newId } from '../new-id';
import { readStorage, removeStorage, writeStorage } from '../storage';
import {
  MAX_IMAGE_ATTACHMENT_BYTES,
  imageAttachmentRequirements,
  isSupportedImage,
  mayBeImage
} from './image-attachment';

export interface ComposeDraft extends AttachmentDraft {
  file: File | null;
  previewUrl: string | null;
  progress: number;
  error: string | null;
}

const imageFallbackCodes = new Set([
  'media_type_unsupported',
  'media_invalid_image',
  'media_pixel_limit',
  'media_too_large'
]);

function isHeif(file: File): boolean {
  return /^image\/hei[cf](?:-sequence)?$/i.test(file.type) || /\.hei[cf]$/i.test(file.name);
}

function disposePreview(draft: ComposeDraft): void {
  if (draft.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(draft.previewUrl);
}

export class AttachmentComposeStore {
  readonly #drafts = ref<ComposeDraft[]>([]);
  readonly #busy = ref(false);
  readonly #chatFiles = ref(false);
  readonly #lastError = ref<string | null | (() => string)>(null);
  readonly #lifetime = new AbortController();

  private readonly storageKey: string;

  constructor(
    readonly context: AttachmentContext,
    readonly contextId: string,
    readonly ownerId?: string,
    chatFiles = false
  ) {
    markRaw(this);
    this.#chatFiles.value = chatFiles;
    const scope = ownerId ? `account:${ownerId}:` : '';
    this.storageKey = `voice-room:attachment-drafts:${scope}${context}:${contextId}`;
    try {
      const ids: unknown = JSON.parse(readStorage(this.storageKey) || '[]');
      if (isArray(ids) && ids.length) {
        void this.resume(ids.filter((id): id is string => typeof id === 'string')).catch(() => {});
      }
    } catch {
      removeStorage(this.storageKey);
    }
  }

  get drafts(): ComposeDraft[] {
    return this.#drafts.value;
  }
  set drafts(value: ComposeDraft[]) {
    this.#drafts.value = value;
  }
  get busy(): boolean {
    return this.#busy.value;
  }
  set busy(value: boolean) {
    this.#busy.value = value;
  }
  get chatFiles(): boolean {
    return this.#chatFiles.value;
  }
  set chatFiles(value: boolean) {
    const disabled = this.#chatFiles.value && !value;
    this.#chatFiles.value = value;
    if (disabled) {
      this.drafts = this.drafts.filter((draft) => draft.kind !== 'file');
      this.persist();
    }
  }
  get lastError(): string | null {
    return typeof this.#lastError.value === 'function' ? this.#lastError.value() : this.#lastError.value;
  }
  set lastError(value: string | null | (() => string)) {
    this.#lastError.value = value;
  }

  get readyIds(): string[] {
    return this.drafts.filter((draft) => draft.state === 'ready').map((draft) => draft.id);
  }
  get canSend(): boolean {
    return this.drafts.length > 0 && this.drafts.every((draft) => draft.state === 'ready');
  }

  async addFiles(files: Iterable<File, unknown, unknown>): Promise<void> {
    if (this.busy || this.#lifetime.signal.aborted) return;
    this.lastError = null;
    this.busy = true;
    try {
      const candidates = Array.from(files).slice(0, Math.max(0, MAX_ATTACHMENTS - this.drafts.length));
      for (const file of candidates) {
        const image = isSupportedImage(file) && file.size > 0 && file.size <= MAX_IMAGE_ATTACHMENT_BYTES;
        if (!this.chatFiles && !image) throw new Error(imageAttachmentRequirements());
        const kind = image && !(this.chatFiles && isHeif(file)) ? 'image' : 'file';
        if (kind === 'file' && file.size < 1) throw new Error(t('Файл пуст'));
        if (kind === 'file' && file.size > CHAT_FILE_MAX_BYTES) throw new Error(t('Файл больше 25 МБ'));
        await this.upload(file, kind);
      }
    } finally {
      this.busy = false;
    }
  }

  async addDiagnostics(build: (signal: AbortSignal) => Promise<File>): Promise<void> {
    // This store belongs to one owner and one authentication generation.
    const signal = this.#lifetime.signal;
    if (signal.aborted || this.busy || this.drafts.length >= MAX_ATTACHMENTS) return;
    this.lastError = null;
    this.busy = true;
    try {
      const file = await build(signal);
      if (signal.aborted) return;
      if (file.type !== DIAGNOSTICS_MIME_TYPE || file.size < 1 || file.size > DIAGNOSTICS_MAX_BYTES) {
        throw new Error(t('Не удалось приложить диагностику'));
      }
      await this.upload(file, 'diagnostics');
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      this.busy = false;
    }
  }

  private async upload(file: File, kind: AttachmentKind): Promise<void> {
    const signal = this.#lifetime.signal;
    if (signal.aborted) return;
    let draft: ComposeDraft | null = null;
    try {
      const slot = await createAttachmentSlot(
        {
          context: this.context,
          bytes: file.size,
          clientRequestId: newId(),
          ...(kind !== 'image' && { kind }),
          ...(kind === 'file' && { name: file.name, mimeType: file.type || 'application/octet-stream' })
        },
        signal
      );
      if (signal.aborted) return;
      if (kind === 'file' && !this.chatFiles) {
        await deleteAttachment(slot.id, signal).catch(() => {});
        return;
      }
      this.drafts.push({
        ...slot,
        kind,
        file,
        previewUrl: kind === 'image' ? URL.createObjectURL(file) : null,
        progress: 0,
        error: null
      });
      // The reactive proxy of the pushed draft, which the UI watches.
      const added = this.drafts.at(-1);
      if (!added) return;
      draft = added;
      this.persist();
      const uploaded = await uploadAttachmentContent(
        slot.id,
        file,
        (progress) => {
          added.progress = progress;
        },
        signal,
        kind
      );
      if (signal.aborted) return;
      Object.assign(added, uploaded, { progress: 1 });
      await this.waitUntilTerminal(added);
      if (added.state !== 'failed' || !this.canFallBack(file, kind, added.failureCode)) return;
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof ApiError && this.canFallBack(file, kind, error.code))) {
        if (!draft || draft.state === 'ready') throw error;
        if (kind === 'file') {
          draft.state = 'failed';
          draft.error = error instanceof Error ? currentErrorMessage(error) : t('Не удалось загрузить файл');
        } else {
          this.lastError = () => (error instanceof Error ? currentErrorMessage(error) : t('Ошибка загрузки'));
          await deleteAttachment(draft.id, signal).catch(() => {});
          disposePreview(draft);
          this.drafts = this.drafts.filter((item) => item.id !== draft?.id);
          this.persist();
        }
        return;
      }
    }
    // Release the rejected image's reservation before sending the same bytes again.
    if (draft && !this.drafts.includes(draft)) return;
    if (draft) await this.remove(draft);
    await this.upload(file, 'file');
  }

  private canFallBack(file: File, kind: AttachmentKind, code: string | null): boolean {
    return this.chatFiles && kind === 'image' && file.size <= CHAT_FILE_MAX_BYTES && imageFallbackCodes.has(code ?? '');
  }

  async waitUntilTerminal(draft: ComposeDraft): Promise<void> {
    const signal = this.#lifetime.signal;
    for (let attempt = 0; attempt < 120 && (draft.state === 'pending' || draft.state === 'processing'); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      if (signal.aborted) return;
      Object.assign(draft, await getAttachmentStatus(draft.id, signal));
    }
  }

  async resume(ids: string[]): Promise<void> {
    const signal = this.#lifetime.signal;
    if (signal.aborted) return;
    const statuses = await Promise.all(ids.slice(0, MAX_ATTACHMENTS).map((id) => getAttachmentStatus(id, signal)));
    if (signal.aborted) return;
    this.drafts = statuses
      .filter(
        (draft) =>
          draft.context === this.context && draft.state !== 'deleted' && (this.chatFiles || draft.kind !== 'file')
      )
      .map((draft) => ({
        ...draft,
        file: null,
        previewUrl: null,
        progress: draft.state === 'ready' ? 1 : 0,
        error: null
      }));
    this.persist();
    await Promise.all(
      this.drafts
        .filter((draft) => draft.state === 'pending' || draft.state === 'processing')
        .map((draft) => this.waitUntilTerminal(draft))
    );
  }

  move(from: number, to: number): void {
    if (from === to || from < 0 || to < 0 || from >= this.drafts.length || to >= this.drafts.length) return;
    const [draft] = this.drafts.splice(from, 1);
    if (!draft) return;
    this.drafts.splice(to, 0, draft);
    this.persist();
  }

  async retry(draft: ComposeDraft): Promise<void> {
    const signal = this.#lifetime.signal;
    if (signal.aborted) return;
    if (draft.kind === 'file') {
      if (!draft.file || !this.chatFiles || this.busy) return;
      this.busy = true;
      this.lastError = null;
      try {
        await this.remove(draft);
        await this.upload(draft.file, 'file');
      } catch (error) {
        if (!signal.aborted) {
          this.lastError = () => (error instanceof Error ? currentErrorMessage(error) : t('Не удалось загрузить файл'));
        }
      } finally {
        this.busy = false;
      }
      return;
    }
    draft.error = null;
    Object.assign(draft, await retryAttachment(draft.id, signal));
    await this.waitUntilTerminal(draft);
  }

  async remove(draft: ComposeDraft): Promise<void> {
    const signal = this.#lifetime.signal;
    if (signal.aborted) return;
    await deleteAttachment(draft.id, signal);
    disposePreview(draft);
    this.drafts = this.drafts.filter((item) => item.id !== draft.id);
    this.persist();
  }

  private persist(): void {
    if (this.#lifetime.signal.aborted) return;
    if (this.drafts.length) writeStorage(this.storageKey, JSON.stringify(this.drafts.map((draft) => draft.id)));
    else removeStorage(this.storageKey);
  }

  clearBound(): void {
    this.drafts.forEach(disposePreview);
    this.drafts = [];
    this.persist();
  }

  discard(): void {
    for (const draft of this.drafts) {
      disposePreview(draft);
      void deleteAttachment(draft.id).catch(() => {});
    }
    this.drafts = [];
    this.persist();
  }

  invalidate(): void {
    this.#lifetime.abort();
    this.clearBound();
    this.busy = false;
    removeStorage(this.storageKey);
  }
}

export function filesFromClipboard(event: ClipboardEvent, chatFiles: boolean): File[] {
  const data = event.clipboardData;
  if (!data) return [];
  const files = filesFromDataTransfer(data, chatFiles);
  if (files.length) return files;
  return Array.from(data.items)
    .filter((item) => item.kind === 'file' && (chatFiles || mayBeImage(item.type)))
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null && (chatFiles || isImageCandidate(file)));
}

function isImageCandidate(file: File): boolean {
  // Route unsupported image MIME types to the composer so it can explain the refusal.
  return file.type ? mayBeImage(file.type) : isSupportedImage(file);
}

export function filesFromDataTransfer(data: DataTransfer | null, chatFiles: boolean): File[] {
  if (!data) return [];
  const files = Array.from(data.files);
  return chatFiles ? files : files.filter(isImageCandidate);
}

export function dataTransferHasFiles(data: DataTransfer | null, chatFiles: boolean): boolean {
  if (!data) return false;
  const fileItems = Array.from(data.items).filter((item) => item.kind === 'file');
  if (fileItems.some((item) => chatFiles || mayBeImage(item.type))) return true;
  return fileItems.length === 0 && Array.from(data.types).includes('Files');
}
