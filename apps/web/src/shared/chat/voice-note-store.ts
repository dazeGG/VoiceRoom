// The voice message of one direct conversation, from the first word until the
// server has the file. It outlives the composer, so a failed upload or a
// recording left behind by switching threads is still there on return.

import { markRaw, ref, shallowRef } from 'vue';
import { VOICE_MAX_DURATION_MS, type VoiceNote } from '@voiceroom/shared/contracts/media';
import type { ReplyPointer } from '@voiceroom/shared/contracts/messages';
import { t } from '@/shared/i18n';
import { currentErrorMessage } from '@/shared/i18n/localized-text';
import {
  createAttachmentSlot,
  deleteAttachment,
  getAttachmentStatus,
  uploadAttachmentContent
} from '../../api/attachments';
import { newId } from '../new-id';
import { startVoiceCapture, type VoiceCapture } from './voice-capture';
import { voicePeaks } from './voice-peaks';
import { stopVoicePlayback } from './voice-player';

export const VOICE_MIN_DURATION_MS = 1000;
// Enough to cross the widest composer.
const LIVE_BARS = 260;
const PREVIEW_BARS = 140;
const TICK_MS = 100;

export type VoicePhase = 'idle' | 'starting' | 'recording' | 'recorded' | 'uploading' | 'failed';

interface Recording {
  file: File;
  note: VoiceNote;
  /** A finer waveform than the message carries: the preview is as wide as the composer. */
  previewPeaks: number[];
}

export type VoiceDeliver = (attachmentId: string, replyTo: ReplyPointer | undefined) => void;

function startError(error: unknown): string {
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return t('Нет доступа к микрофону, разрешите его в настройках браузера');
  }
  if (name === 'NotFoundError') return t('Микрофон не найден');
  return t('Не удалось начать запись');
}

export class VoiceNoteStore {
  readonly #phase = ref<VoicePhase>('idle');
  readonly #elapsed = ref(0);
  readonly #live = shallowRef<number[]>([]);
  readonly #recording = shallowRef<Recording | null>(null);
  readonly #error = ref('');

  #capture: VoiceCapture | null = null;
  #levels: number[] = [];
  #startedAt = 0;
  #timer: ReturnType<typeof setInterval> | undefined;
  #stopping: Promise<'kept' | 'short'> | null = null;
  #upload: AbortController | null = null;
  /** Changes with every start and discard, so a late answer is dropped. */
  #generation = 0;
  #replyTo: ReplyPointer | undefined;
  #deliver: VoiceDeliver | null = null;

  constructor() {
    markRaw(this);
  }

  get phase(): VoicePhase {
    return this.#phase.value;
  }
  get elapsedMs(): number {
    return this.#recording.value?.note.durationMs ?? this.#elapsed.value;
  }
  /** Bars 0..100 to draw: the latest loudness while recording, then the whole message. */
  get peaks(): number[] {
    return this.#recording.value?.previewPeaks ?? this.#live.value;
  }
  /** The kept recording, for its preview. */
  get file(): File | null {
    return this.#recording.value?.file ?? null;
  }
  get error(): string {
    return this.#error.value;
  }

  /** Answers a message for the person when the microphone could not be opened. */
  async start(): Promise<string | null> {
    if (this.phase !== 'idle') return null;
    const generation = ++this.#generation;
    this.#phase.value = 'starting';
    this.#levels = [];
    this.#live.value = [];
    this.#elapsed.value = 0;
    this.#error.value = '';
    stopVoicePlayback();
    let capture: VoiceCapture;
    try {
      capture = await startVoiceCapture(
        (level) => {
          this.#levels.push(level);
          this.#live.value = this.#levels.slice(-LIVE_BARS).map((value) => Math.round(value * 100));
        },
        () => void this.stop()
      );
    } catch (error) {
      if (generation !== this.#generation) return null;
      this.#phase.value = 'idle';
      return startError(error);
    }
    if (generation !== this.#generation) {
      capture.cancel();
      return null;
    }
    this.#capture = capture;
    this.#startedAt = Date.now();
    this.#phase.value = 'recording';
    this.#timer = setInterval(() => {
      this.#elapsed.value = Math.min(VOICE_MAX_DURATION_MS, Date.now() - this.#startedAt);
      if (this.#elapsed.value >= VOICE_MAX_DURATION_MS) void this.stop();
    }, TICK_MS);
    return null;
  }

  /** Ends the recording and keeps it; one shorter than a second is dropped. */
  stop(): Promise<'kept' | 'short'> {
    if (this.phase === 'starting') this.discard();
    this.#stopping ??= this.#finish().finally(() => (this.#stopping = null));
    return this.#stopping;
  }

  async #finish(): Promise<'kept' | 'short'> {
    const capture = this.#capture;
    if (!capture) return 'kept';
    const generation = this.#generation;
    this.#capture = null;
    clearInterval(this.#timer);
    const durationMs = Math.min(VOICE_MAX_DURATION_MS, Math.round(Date.now() - this.#startedAt));
    if (durationMs < VOICE_MIN_DURATION_MS) {
      capture.cancel();
      this.discard();
      return 'short';
    }
    const file = await capture.finish();
    if (generation !== this.#generation) return 'kept';
    if (!file.size) {
      this.discard();
      return 'short';
    }
    this.#recording.value = {
      file,
      note: { durationMs, peaks: voicePeaks(this.#levels) },
      previewPeaks: voicePeaks(this.#levels, PREVIEW_BARS)
    };
    this.#phase.value = 'recorded';
    return 'kept';
  }

  /** Uploads and hands the attachment over; also the retry of a failed upload. */
  async send(deliver: VoiceDeliver, replyTo?: ReplyPointer): Promise<'sent' | 'short' | 'failed'> {
    if (this.phase === 'recording') {
      // A second press while the first one is still ending the recording.
      if (this.#deliver) return 'failed';
      this.#deliver = deliver;
      this.#replyTo = replyTo;
      if ((await this.stop()) === 'short') return 'short';
    } else if (this.phase === 'recorded') {
      this.#deliver = deliver;
      this.#replyTo = replyTo;
    }
    const recording = this.#recording.value;
    if (!recording || !this.#deliver || (this.phase !== 'recorded' && this.phase !== 'failed')) return 'failed';
    const generation = this.#generation;
    const upload = new AbortController();
    this.#upload = upload;
    this.#phase.value = 'uploading';
    this.#error.value = '';
    try {
      const id = await this.#store(recording, upload.signal);
      if (generation !== this.#generation) return 'failed';
      const hand = this.#deliver;
      const reply = this.#replyTo;
      this.discard();
      hand(id, reply);
      return 'sent';
    } catch (error) {
      if (generation !== this.#generation) return 'failed';
      this.#phase.value = 'failed';
      this.#error.value =
        error instanceof Error && error.message
          ? currentErrorMessage(error)
          : t('Не удалось отправить голосовое сообщение');
      return 'failed';
    }
  }

  async #store({ file, note }: Recording, signal: AbortSignal): Promise<string> {
    let attachment = await createAttachmentSlot(
      { context: 'dm', kind: 'file', clientRequestId: newId(), bytes: file.size, mimeType: file.type, voice: note },
      signal
    );
    try {
      attachment = await uploadAttachmentContent(attachment.id, file, () => {}, signal, 'file');
      for (let attempt = 0; attempt < 60 && ['pending', 'processing'].includes(attachment.state); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        signal.throwIfAborted();
        attachment = await getAttachmentStatus(attachment.id, signal);
      }
      if (attachment.state !== 'ready') throw new Error(t('Не удалось отправить голосовое сообщение'));
      return attachment.id;
    } catch (error) {
      void deleteAttachment(attachment.id).catch(() => {});
      throw error;
    }
  }

  discard(): void {
    this.#generation += 1;
    clearInterval(this.#timer);
    this.#capture?.cancel();
    this.#capture = null;
    this.#upload?.abort();
    this.#upload = null;
    this.#recording.value = null;
    this.#deliver = null;
    this.#replyTo = undefined;
    this.#levels = [];
    this.#live.value = [];
    this.#elapsed.value = 0;
    this.#error.value = '';
    this.#phase.value = 'idle';
  }
}

const stores = new Map<string, VoiceNoteStore>();

export function getVoiceNoteStore(ownerId: string, peerId: string): VoiceNoteStore {
  const key = JSON.stringify([ownerId, peerId]);
  let store = stores.get(key);
  if (!store) {
    store = new VoiceNoteStore();
    stores.set(key, store);
  }
  return store;
}

export function discardVoiceNote(ownerId: string, peerId: string): void {
  stores.get(JSON.stringify([ownerId, peerId]))?.discard();
}

export function clearVoiceNoteStores(): void {
  for (const store of stores.values()) store.discard();
  stores.clear();
}
