import { RECORDED_STANDARD_UI_CUES } from '../core/config';
import { createLogger, errorContext } from '../diagnostics';

const log = createLogger('room:cue-files');

export type CueSet = 'standard' | 'newyear';

/** The melodies of a call; the other ids are short UI cues. */
const CALL_MELODIES = ['ringtone', 'ringback', 'ring'] as const;
const UI_CUES = [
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

export type CueFileId = (typeof CALL_MELODIES)[number] | (typeof UI_CUES)[number];

// Hashed build assets: Vite emits each file once and hands back its URL. `no-inline`
// keeps the small cues out of base64 data: URLs, which the CSP does not let fetch() read.
const urls = import.meta.glob<string>('./sounds/*/*.ogg', { query: '?no-inline', import: 'default', eager: true });

function fileUrl(set: CueSet, id: CueFileId): string | undefined {
  return urls[`./sounds/${set}/${id}.ogg`];
}

let currentSet: CueSet = 'standard';
const decoded = new Map<string, AudioBuffer>();
const pending = new Map<string, Promise<void>>();
const failed = new Set<string>();

/** Chosen by the host: the New Year set while its season and switch are on, the standard set otherwise. */
export function setCueSet(set: CueSet): void {
  currentSet = set;
}

export function getCueSet(): CueSet {
  return currentSet;
}

function isRecorded(set: CueSet, id: CueFileId): boolean {
  if (set !== 'standard' || RECORDED_STANDARD_UI_CUES) return true;
  return CALL_MELODIES.some((melody) => melody === id);
}

function load(context: BaseAudioContext, set: CueSet, id: CueFileId): void {
  const key = `${set}.${id}`;
  if (decoded.has(key) || pending.has(key) || failed.has(key)) return;
  const url = fileUrl(set, id);
  if (!url) {
    failed.add(key);
    return;
  }
  const task = fetch(url)
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.arrayBuffer();
    })
    .then((bytes) => context.decodeAudioData(bytes))
    .then((buffer) => void decoded.set(key, buffer))
    .catch((error: unknown) => {
      failed.add(key);
      log.warn(`cue ${key} unavailable`, errorContext(error));
    })
    .finally(() => void pending.delete(key));
  pending.set(key, task);
}

/** The decoded file for a cue in the current set, or undefined (and the load started) when the oscillator cue must play. */
export function getCueBuffer(context: BaseAudioContext, id: CueFileId): AudioBuffer | undefined {
  if (!isRecorded(currentSet, id)) return undefined;
  const buffer = decoded.get(`${currentSet}.${id}`);
  if (!buffer) load(context, currentSet, id);
  return buffer;
}

/** Settles once the current set's file for a cue is decoded or has failed. */
export function whenCueSettled(id: CueFileId): Promise<void> {
  return pending.get(`${currentSet}.${id}`) ?? Promise.resolve();
}

/** Fetches and decodes the whole current set; a failed file is tried again here. */
export function preloadCueSet(context: BaseAudioContext): void {
  for (const id of [...CALL_MELODIES, ...UI_CUES]) {
    if (!isRecorded(currentSet, id)) continue;
    failed.delete(`${currentSet}.${id}`);
    load(context, currentSet, id);
  }
}

export function resetCueFilesForTest(): void {
  currentSet = 'standard';
  decoded.clear();
  pending.clear();
  failed.clear();
}
