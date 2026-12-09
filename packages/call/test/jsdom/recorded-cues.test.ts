import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { installWebCallPortsForTest } from '../../../../apps/web/test/helpers/call-ports';

// Loads the real cue engine and audio bus with a fake Web Audio, and counts what each cue plays.

class FakeParam {
  value = 1;
  setValueAtTime(): void {}
  exponentialRampToValueAtTime(): void {}
  cancelScheduledValues(): void {}
}

class FakeNode {
  gain = new FakeParam();
  frequency = new FakeParam();
  threshold = new FakeParam();
  knee = new FakeParam();
  ratio = new FakeParam();
  attack = new FakeParam();
  release = new FakeParam();
  connected: FakeNode[] = [];
  connect(node: FakeNode) {
    this.connected.push(node);
  }
  disconnect() {
    this.connected = [];
  }
}

class FakeBufferSource extends FakeNode {
  buffer: unknown = null;
  loop = false;
  started = 0;
  stopped = 0;
  private listeners = new Map<string, () => void>();
  start() {
    this.started += 1;
  }
  stop() {
    this.stopped += 1;
    this.listeners.get('ended')?.();
  }
  addEventListener(name: string, listener: () => void) {
    this.listeners.set(name, listener);
  }
}

class FakeOscillator extends FakeNode {
  type = 'sine';
  start() {}
  stop() {}
  addEventListener() {}
}

const created: { buffers: FakeBufferSource[]; oscillators: FakeOscillator[]; gains: FakeNode[] } = {
  buffers: [],
  oscillators: [],
  gains: []
};
let decode: (bytes: ArrayBuffer) => Promise<unknown>;

class FakeAudioContext {
  currentTime = 0;
  state = 'running';
  destination = new FakeNode();
  createGain() {
    const node = new FakeNode();
    created.gains.push(node);
    return node;
  }
  createDynamicsCompressor() {
    return new FakeNode();
  }
  createOscillator() {
    const node = new FakeOscillator();
    created.oscillators.push(node);
    return node;
  }
  createBufferSource() {
    const node = new FakeBufferSource();
    created.buffers.push(node);
    return node;
  }
  decodeAudioData(bytes: ArrayBuffer) {
    return decode(bytes);
  }
  addEventListener() {}
  resume() {
    return Promise.resolve();
  }
}

const fetched: string[] = [];

async function load() {
  vi.resetModules();
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('fetch', async (url: string) => {
    fetched.push(url);
    return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
  });
  await installWebCallPortsForTest();
  const cues = await import('@voiceroom/call/engine/media/cues');
  const files = await import('@voiceroom/call/engine/media/cue-files');
  const bus = await import('@voiceroom/call/engine/services/audio-bus');
  const config = await import('@voiceroom/call/engine/core/config');
  return { cues, files, bus, config };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  created.buffers.length = 0;
  created.oscillators.length = 0;
  created.gains.length = 0;
  fetched.length = 0;
  decode = async () => ({ duration: 1 });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('before a file is decoded the old oscillator cue plays, and the next one plays the file', async () => {
  const { cues, files } = await load();
  cues.playDirectMessageCue();
  expect(created.oscillators.length).toBeGreaterThan(0);
  expect(created.buffers).toHaveLength(0);

  await settle();
  created.oscillators.length = 0;
  cues.playDirectMessageCue();
  expect(created.buffers).toHaveLength(1);
  expect(created.buffers[0]?.started).toBe(1);
  expect(created.buffers[0]?.loop).toBe(false);
  expect(created.oscillators).toHaveLength(0);
  expect(files.getCueSet()).toBe('standard');
});

test('a recorded cue is mixed at unity on the notification bus, not boosted again', async () => {
  const { cues, files, bus, config } = await load();
  files.preloadCueSet(bus.getSharedAudioContext());
  await settle();
  cues.playDirectMessageCue();

  const source = created.buffers[0];
  const gain = source?.connected[0];
  expect(config.RECORDED_CUE_GAIN).toBe(1);
  expect(gain?.gain.value).toBe(config.RECORDED_CUE_GAIN);
  expect(gain?.connected).toEqual([bus.getAudioBusInput('sfx')]);
  // The oscillator DM cue peaks at 0.03 * boost; the file is matched to that level (-17.3 dBFS vs about -16.5).
  const oscillatorPeakDb = 20 * Math.log10(0.03 * config.NOTIFICATION_VOLUME_BOOST);
  expect(Math.abs(oscillatorPeakDb - -17.3)).toBeLessThan(1.5);
  expect(config.RECORDED_CUE_GAIN).toBeLessThan(config.NOTIFICATION_VOLUME_BOOST);
});

test('the chosen set decides which files are fetched', async () => {
  const { files, bus } = await load();
  files.preloadCueSet(bus.getSharedAudioContext());
  await settle();
  expect(fetched.length).toBeGreaterThan(0);
  expect(fetched.every((url) => url.includes('/standard/'))).toBe(true);

  fetched.length = 0;
  files.setCueSet('newyear');
  files.preloadCueSet(bus.getSharedAudioContext());
  await settle();
  expect(fetched.length).toBeGreaterThan(0);
  expect(fetched.every((url) => url.includes('/newyear/'))).toBe(true);
});

test('a file that fails to decode keeps playing the oscillator cue', async () => {
  decode = async () => {
    throw new Error('bad data');
  };
  const { cues } = await load();
  cues.playDirectMessageCue();
  await settle();
  created.oscillators.length = 0;
  cues.playDirectMessageCue();
  expect(created.buffers).toHaveLength(0);
  expect(created.oscillators.length).toBeGreaterThan(0);
});

test('the ringer loops the ringtone file until the signal aborts', async () => {
  vi.useFakeTimers();
  const { cues, files, bus } = await load();
  files.preloadCueSet(bus.getSharedAudioContext());
  await vi.advanceTimersByTimeAsync(0);
  const controller = new AbortController();
  cues.startCallRinger(controller.signal);
  expect(created.buffers).toHaveLength(1);
  expect(created.buffers[0]?.loop).toBe(true);
  expect(created.oscillators).toHaveLength(0);

  await vi.advanceTimersByTimeAsync(10_000);
  expect(created.buffers).toHaveLength(1);
  expect(created.oscillators).toHaveLength(0);

  controller.abort();
  expect(created.buffers[0]?.stopped).toBe(1);
});

test('without the file the ringer repeats the oscillator ring every 3 s and takes the loop once it is ready', async () => {
  vi.useFakeTimers();
  let release: () => void = () => {};
  decode = () => new Promise((resolve) => (release = () => resolve({ duration: 4 })));
  const { cues } = await load();
  const controller = new AbortController();
  cues.startCallRinger(controller.signal);
  const first = created.oscillators.length;
  expect(first).toBeGreaterThan(0);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(created.oscillators.length).toBe(first * 2);

  release();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(created.buffers).toHaveLength(1);
  expect(created.buffers[0]?.loop).toBe(true);
  const count = created.oscillators.length;
  await vi.advanceTimersByTimeAsync(9_000);
  expect(created.oscillators.length).toBe(count);

  controller.abort();
  expect(created.buffers[0]?.stopped).toBe(1);
});

test('the ringback loops its file and stops on abort; it waits for a file that is still decoding', async () => {
  vi.useFakeTimers();
  let release: () => void = () => {};
  decode = () => new Promise((resolve) => (release = () => resolve({ duration: 4 })));
  const { cues } = await load();
  const controller = new AbortController();
  const started = cues.startCallRingback(controller.signal);
  expect(created.buffers).toHaveLength(0);
  expect(created.oscillators).toHaveLength(0);

  await vi.advanceTimersByTimeAsync(0);
  release();
  await started;
  expect(created.buffers).toHaveLength(1);
  expect(created.buffers[0]?.loop).toBe(true);
  controller.abort();
  expect(created.buffers[0]?.stopped).toBe(1);
});

test('a ringback aborted while the file decodes never starts', async () => {
  vi.useFakeTimers();
  let release: () => void = () => {};
  decode = () => new Promise((resolve) => (release = () => resolve({ duration: 4 })));
  const { cues } = await load();
  const controller = new AbortController();
  const started = cues.startCallRingback(controller.signal);
  await vi.advanceTimersByTimeAsync(0);
  controller.abort();
  release();
  await started;
  expect(created.buffers).toHaveLength(0);
});
