import { createLogger, errorContext } from '../diagnostics';

const log = createLogger('room:cue-files');

const CUE_IDS = [
  'ringtone',
  'ringback',
  'ring',
  'dm',
  'room-chat',
  'friend-request',
  'friend-accepted',
  'voice-lost',
  'peer-join',
  'peer-leave',
  'mic-mute',
  'mic-unmute',
  'output-mute',
  'output-unmute',
  'stream-start',
  'stream-stop',
  'stream-viewer-join',
  'stream-viewer-leave'
] as const;

/** `new-year` is long and needed once a year, so it is not loaded with the rest. */
export type CueFileId = (typeof CUE_IDS)[number] | 'new-year';

// Hashed build assets: Vite emits each file once and hands back its URL. `no-inline`
// keeps the small cues out of base64 data: URLs, which the CSP does not let fetch() read.
const urls = import.meta.glob<string>('./sounds/standard/*.ogg', {
  query: '?no-inline',
  import: 'default',
  eager: true
});

const decoded = new Map<CueFileId, AudioBuffer>();
const pending = new Map<CueFileId, Promise<void>>();
const failed = new Set<CueFileId>();

function load(context: BaseAudioContext, id: CueFileId): void {
  if (decoded.has(id) || pending.has(id) || failed.has(id)) return;
  const url = urls[`./sounds/standard/${id}.ogg`];
  if (!url) {
    failed.add(id);
    return;
  }
  const task = fetch(url)
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.arrayBuffer();
    })
    .then((bytes) => context.decodeAudioData(bytes))
    .then((buffer) => void decoded.set(id, buffer))
    .catch((error: unknown) => {
      failed.add(id);
      log.warn(`cue ${id} unavailable`, errorContext(error));
    })
    .finally(() => void pending.delete(id));
  pending.set(id, task);
}

/** Returns the decoded cue or starts loading its file. */
export function getCueBuffer(context: BaseAudioContext, id: CueFileId): AudioBuffer | undefined {
  const buffer = decoded.get(id);
  if (!buffer) load(context, id);
  return buffer;
}

/** Settles once the cue file is decoded or has failed. */
export function whenCueSettled(id: CueFileId): Promise<void> {
  return pending.get(id) ?? Promise.resolve();
}

/** Preloads cue files and retries failed loads. */
export function preloadCueFiles(context: BaseAudioContext): void {
  failed.clear();
  for (const id of CUE_IDS) load(context, id);
}

export function resetCueFilesForTest(): void {
  decoded.clear();
  pending.clear();
  failed.clear();
}
