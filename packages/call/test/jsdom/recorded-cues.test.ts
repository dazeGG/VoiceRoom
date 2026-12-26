import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { installWebCallPortsForTest } from '../../../../apps/web/test/helpers/call-ports';

vi.mock('@voiceroom/call/engine/room/presence', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  postState: vi.fn(async () => {})
}));

// Loads the real cue engine and audio bus with a fake Web Audio, and counts what each cue plays.

class FakeParam {
  value = 1;
  setValueAtTime(): void {}
  exponentialRampToValueAtTime(): void {}
  cancelScheduledValues(): void {}
  setTargetAtTime(): void {}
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
  stoppedAt = 0;
  private listeners = new Map<string, () => void>();
  startedWith: number[] = [];
  start(...when: number[]) {
    this.started += 1;
    this.startedWith = when;
  }
  stop(when = 0) {
    this.stopped += 1;
    this.stoppedAt = when;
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
    this.state = 'running';
    return Promise.resolve();
  }
}

async function load() {
  vi.resetModules();
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('fetch', async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }));
  await installWebCallPortsForTest();
  const cues = await import('@voiceroom/call/engine/media/cues');
  const files = await import('@voiceroom/call/engine/media/cue-files');
  const bus = await import('@voiceroom/call/engine/services/audio-bus');
  const config = await import('@voiceroom/call/engine/core/config');
  return { cues, files, bus, config };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  localStorage.clear();
  created.buffers.length = 0;
  created.oscillators.length = 0;
  created.gains.length = 0;
  decode = async () => ({ duration: 1 });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test.each(['microphone', 'output'])('the first dock %s toggle waits for its recording', async (control) => {
  const buffer = { duration: 0.3645 };
  const { promise, resolve } = Promise.withResolvers<typeof buffer>();
  decode = () => promise;
  localStorage.setItem('voice-room:master-volume', '80');
  localStorage.setItem('voice-room:notification-volume', '50');
  const { files, bus } = await load();
  const { state } = await import('@voiceroom/call/engine/core/room-runtime.store');
  const { handleMicButtonClick, toggleOutputMute } = await import('@voiceroom/call/engine/ui/controls');
  Object.assign(state, { joined: true, microphoneDeferred: true, microphoneMode: 'open', muted: false });

  if (control === 'microphone') await handleMicButtonClick(new MouseEvent('click'));
  else toggleOutputMute();
  await settle();
  expect(created.buffers).toHaveLength(0);
  expect(created.oscillators).toHaveLength(0);

  resolve(buffer);
  await files.whenCueSettled(control === 'microphone' ? 'mic-mute' : 'output-mute');
  expect(created.buffers).toHaveLength(1);
  expect(created.buffers[0]?.buffer).toBe(buffer);
  expect(created.buffers[0]?.started).toBe(1);
  expect(created.oscillators).toHaveLength(0);
  if (control === 'output') {
    expect(state.outputMuted).toBe(true);
    const outputBus = created.buffers[0]?.connected[0]?.connected[0];
    expect(outputBus).toBe(bus.getAudioBusInput('outputCue'));
    expect(outputBus?.gain.value).toBeCloseTo(0.4);
    expect(outputBus?.connected).toEqual([bus.getAudioBusGraph().limiter]);
  }
});

test('a cold notification waits for its file and the next one uses the cached buffer', async () => {
  const { cues } = await load();
  cues.playDirectMessageCue();
  expect(created.oscillators).toHaveLength(0);
  expect(created.buffers).toHaveLength(0);

  await settle();
  expect(created.buffers).toHaveLength(1);
  expect(created.buffers[0]?.started).toBe(1);
  expect(created.buffers[0]?.loop).toBe(false);
  cues.playDirectMessageCue();
  expect(created.buffers).toHaveLength(2);
  expect(created.oscillators).toHaveLength(0);
});

test('a dock mic press resumes suspended audio while its cue is decoding', async () => {
  const { promise, resolve } = Promise.withResolvers<{ duration: number }>();
  decode = () => promise;
  const { bus, files } = await load();
  const { state } = await import('@voiceroom/call/engine/core/room-runtime.store');
  const { handleMicButtonClick } = await import('@voiceroom/call/engine/ui/controls');
  const context = bus.getSharedAudioContext();
  Object.assign(context, { state: 'suspended' });
  const resume = vi.spyOn(context, 'resume');
  Object.assign(state, { joined: true, microphoneDeferred: true, microphoneMode: 'open', muted: false });

  await handleMicButtonClick(new MouseEvent('click'));
  expect(resume).toHaveBeenCalledOnce();
  expect(created.buffers).toHaveLength(0);
  resolve({ duration: 0.34 });
  await files.whenCueSettled('mic-mute');
  expect(created.buffers[0]?.started).toBe(1);
  expect(created.oscillators).toHaveLength(0);
});

test('a recorded cue is mixed at unity on the notification bus, not boosted again', async () => {
  const { cues, files, bus, config } = await load();
  files.preloadCueFiles(bus.getSharedAudioContext());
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

test('a file that fails to decode keeps playing the oscillator cue', async () => {
  decode = async () => {
    throw new Error('bad data');
  };
  const { cues } = await load();
  cues.playDirectMessageCue();
  expect(created.oscillators).toHaveLength(0);
  await settle();
  expect(created.oscillators.length).toBeGreaterThan(0);
  created.oscillators.length = 0;
  cues.playDirectMessageCue();
  await settle();
  expect(created.buffers).toHaveLength(0);
  expect(created.oscillators.length).toBeGreaterThan(0);
});

test('the ringer loops the ringtone file until the signal aborts', async () => {
  vi.useFakeTimers();
  const { cues, files, bus } = await load();
  files.preloadCueFiles(bus.getSharedAudioContext());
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

test('a cold ringer waits for decoding and falls back only after a failure', async () => {
  vi.useFakeTimers();
  const { promise, reject } = Promise.withResolvers<unknown>();
  decode = () => promise;
  const { cues, files, bus } = await load();
  const controller = new AbortController();
  cues.startCallRinger(controller.signal);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(created.oscillators).toHaveLength(0);
  expect(created.buffers).toHaveLength(0);

  reject(new Error('bad data'));
  await vi.advanceTimersByTimeAsync(0);
  const first = created.oscillators.length;
  expect(first).toBeGreaterThan(0);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(created.oscillators.length).toBe(first * 2);

  decode = async () => ({ duration: 4 });
  files.preloadCueFiles(bus.getSharedAudioContext());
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

test('the New Year track starts at the second it is now, once its file is there', async () => {
  const { promise, resolve } = Promise.withResolvers<{ duration: number }>();
  decode = () => promise;
  const { cues, files } = await load();
  let sinceMidnight = -4;
  const control = new AbortController();
  cues.playNewYearTrack(
    () => sinceMidnight,
    () => 1,
    control.signal
  );
  await settle();
  expect(created.buffers).toHaveLength(0);
  sinceMidnight = -3;
  resolve({ duration: 18.5 });
  await files.whenCueSettled('new-year');
  expect(created.buffers).toHaveLength(1);
  // Three seconds before midnight is the seventh second of the recording.
  expect(created.buffers[0]?.startedWith).toEqual([0, 7]);
  control.abort();
  // It fades out before it stops.
  expect(created.buffers[0]?.stopped).toBe(1);
  expect(created.buffers[0]?.stoppedAt).toBeGreaterThan(0);
});

test('the New Year track is silent for the deafened and heard again with the sound', async () => {
  decode = async () => ({ duration: 18.5 });
  const { cues, files, bus } = await load();
  const { state } = await import('@voiceroom/call/engine/core/room-runtime.store');
  cues.preloadNewYearTrack();
  await files.whenCueSettled('new-year');
  expect(bus.getSharedAudioContext().state).toBe('running');
  cues.playNewYearTrack(
    () => 0,
    () => 1,
    new AbortController().signal
  );
  await settle();
  const gain = created.buffers[0]?.connected[0];
  expect(gain?.gain.value).toBe(1);
  state.outputMuted = true;
  await settle();
  expect(gain?.gain.value).toBe(0);
  state.outputMuted = false;
  await settle();
  expect(gain?.gain.value).toBe(1);
});

test('the New Year track follows its own volume while it plays, and deafening still wins', async () => {
  decode = async () => ({ duration: 18.5 });
  const { cues, files } = await load();
  const { state } = await import('@voiceroom/call/engine/core/room-runtime.store');
  const { ref } = await import('vue');
  const volume = ref(0.4);
  cues.preloadNewYearTrack();
  await files.whenCueSettled('new-year');
  cues.playNewYearTrack(
    () => 0,
    () => volume.value,
    new AbortController().signal
  );
  await settle();
  const gain = created.buffers[0]?.connected[0];
  expect(gain?.gain.value).toBeCloseTo(0.4);
  volume.value = 0;
  await settle();
  expect(gain?.gain.value).toBe(0);
  volume.value = 0.7;
  await settle();
  expect(gain?.gain.value).toBeCloseTo(0.7);
  state.outputMuted = true;
  await settle();
  expect(gain?.gain.value).toBe(0);
  state.outputMuted = false;
  await settle();
  expect(gain?.gain.value).toBeCloseTo(0.7);
});

test('the New Year track that is already over does not start, and the usual preload leaves it alone', async () => {
  decode = async () => ({ duration: 18.5 });
  const { cues, files, bus } = await load();
  const fetched: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    fetched.push(url);
    return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
  });
  files.preloadCueFiles(bus.getSharedAudioContext());
  await settle();
  expect(fetched.some((url) => url.includes('new-year'))).toBe(false);
  cues.playNewYearTrack(
    () => 30,
    () => 1,
    new AbortController().signal
  );
  await settle();
  expect(created.buffers).toHaveLength(0);
});
