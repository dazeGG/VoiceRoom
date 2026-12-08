import { getInstalledCallPorts } from '../ports';

// A physical capture can outlive its room. Retry only the original call's stop
// and share its receipt between concurrent microphone requests.
type Retirement = { stop: () => Promise<void>; pending?: Promise<boolean> };
let retirement: Retirement | undefined;

function confirm(entry: Retirement): Promise<boolean> {
  if (entry.pending) return entry.pending;
  entry.pending = entry.stop().then(
    () => {
      if (retirement === entry) retirement = undefined;
      return true;
    },
    () => {
      delete entry.pending;
      return false;
    }
  );
  return entry.pending;
}

export function recordNativeCaptureCutoff(stop: () => Promise<void>): Promise<boolean> {
  retirement = { stop };
  return confirm(retirement);
}

export function pendingNativeCaptureCutoff(): Promise<boolean> | undefined {
  const local = retirement && confirm(retirement);
  const bridge = getInstalledCallPorts()?.platform.desktop.nativeVoice;
  const check = bridge?.awaitCaptureCutoff?.bind(bridge);
  if (!check) return local;
  // Main still owns the old process after renderer reload. A local receipt alone
  // cannot authorize capture in this document.
  const checkShell = async () => {
    if (local && !(await local)) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), 3000);
    });
    try {
      return await Promise.race([timeout, check()]);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };
  return checkShell();
}

let reserved = false;
let opening = 0;
const inputs = new Set<MediaStreamTrack>();

function forgetEndedInputs(): void {
  for (const track of inputs) if (track.readyState === 'ended') inputs.delete(track);
}

// A lobby meter or a browser permission prompt from a previous call may still
// own an input. Inspect its actual tracks before claiming the device for native.
export function reserveNativeCapture(): boolean {
  forgetEndedInputs();
  if (reserved || opening || inputs.size) return false;
  reserved = true;
  return true;
}

export function releaseNativeCapture(): void {
  reserved = false;
}

export async function acquireBrowserInput(
  constraints: MediaStreamConstraints,
  current: () => boolean = () => true
): Promise<MediaStream> {
  const cutoff = pendingNativeCaptureCutoff();
  if ((cutoff && !(await cutoff)) || reserved || !current()) throw Error('Microphone ownership unavailable');
  opening++;
  try {
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    forgetEndedInputs();
    if (!current()) {
      for (const track of stream.getTracks()) track.stop();
      throw Error('Microphone acquisition cancelled');
    }
    for (const track of stream.getAudioTracks()) inputs.add(track);
    return stream;
  } finally {
    opening--;
  }
}
