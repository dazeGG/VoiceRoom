// The browser side of one voice recording: the microphone, the MediaRecorder
// and the loudness meter. Every way out stops the tracks and closes the meter.

import { VOICE_MIME_TYPES } from '@voiceroom/shared/contracts/media';

// Safari only plays mp4 everywhere, so it is preferred, with AAC where the
// browser can be asked for it.
const RECORDER_TYPES = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/ogg;codecs=opus'];
export const LEVEL_INTERVAL_MS = 50;

export function voiceRecorderType(): string | null {
  if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) return null;
  return RECORDER_TYPES.find((type) => MediaRecorder.isTypeSupported(type)) ?? null;
}

export interface VoiceCapture {
  /** Ends the recording and answers the recorded bytes. */
  finish(): Promise<File>;
  /** Drops the recording. */
  cancel(): void;
}

/**
 * Starts recording. `onLevel` reports loudness 0..1, `onEnded` that the browser
 * ended the recording itself (an unplugged or taken microphone).
 */
export async function startVoiceCapture(onLevel: (level: number) => void, onEnded: () => void): Promise<VoiceCapture> {
  const type = voiceRecorderType();
  if (!type) throw new Error('voice recording is not supported');
  // Created before the permission prompt: iOS starts a context only from a press.
  const context = typeof AudioContext === 'undefined' ? null : new AudioContext();
  let stream: MediaStream | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let released = false;

  function release(): void {
    if (released) return;
    released = true;
    clearInterval(timer);
    stream?.getTracks().forEach((track) => track.stop());
    void context?.close().catch(() => {});
  }

  try {
    void context?.resume().catch(() => {});
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recorder = new MediaRecorder(stream, { mimeType: type });
    const chunks: Blob[] = [];
    let ending = false;
    const stopped = new Promise<void>((resolve) => {
      recorder.onstop = () => {
        release();
        resolve();
        if (!ending) onEnded();
      };
    });
    recorder.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    recorder.start();

    if (context) {
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      context.createMediaStreamSource(stream).connect(analyser);
      const samples = new Uint8Array(analyser.fftSize);
      timer = setInterval(() => {
        analyser.getByteTimeDomainData(samples);
        let peak = 0;
        for (const sample of samples) peak = Math.max(peak, Math.abs(sample - 128) / 128);
        onLevel(peak);
      }, LEVEL_INTERVAL_MS);
    }

    function end(): void {
      ending = true;
      if (recorder.state !== 'inactive') recorder.stop();
    }

    return {
      async finish() {
        end();
        await stopped;
        const base = type.split(';')[0] ?? type;
        const extension = VOICE_MIME_TYPES[0] === base ? 'm4a' : base.slice(base.indexOf('/') + 1);
        return new File(chunks, `voice.${extension}`, { type: base });
      },
      cancel() {
        end();
        release();
      }
    };
  } catch (error) {
    release();
    throw error;
  }
}
