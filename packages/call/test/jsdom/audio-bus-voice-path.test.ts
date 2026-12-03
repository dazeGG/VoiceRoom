import { installWebCallPortsForTest } from '../../../../apps/web/test/helpers/call-ports';
import { test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { instanceOf } from '../../../../apps/web/test/helpers/assert.ts';
import { FakeMediaStream, FakeMediaStreamTrack } from '../../../../apps/web/test/helpers/fake-media.ts';

// Loads the real audio bus through Vite with just enough of the browser
// stubbed to watch which path a remote voice takes.

type FakeGain = {
  value: number;
  scheduled: Array<[number, number]>;
  cancelScheduledValues(): void;
  setValueAtTime(value: number, at: number): void;
};

class FakeNode {
  gain: FakeGain;
  connected: FakeNode[];
  constructor() {
    this.gain = {
      value: 1,
      scheduled: [],
      cancelScheduledValues() {
        this.scheduled = [];
      },
      setValueAtTime(value: number, at: number) {
        this.scheduled.push([value, at]);
      }
    };
    this.connected = [];
  }
  connect(node: FakeNode) {
    this.connected.push(node);
  }
  disconnect() {
    this.connected = [];
  }
}

class FakeAudioContext {
  currentTime: number;
  destination: FakeNode;
  sources: number;
  constructor() {
    this.currentTime = 0;
    this.destination = new FakeNode();
    this.sources = 0;
  }
  createGain() {
    return new FakeNode();
  }
  createDynamicsCompressor() {
    const node = new FakeNode();
    for (const key of ['threshold', 'knee', 'ratio', 'attack', 'release']) Object.assign(node, { [key]: { value: 0 } });
    return node;
  }
  createMediaStreamSource() {
    this.sources += 1;
    return new FakeNode();
  }
}

async function loadBus(storage = {}) {
  const store = new Map(Object.entries(storage));
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (store.has(key) ? store.get(key) : null),
    setItem: (key: string, value: unknown) => store.set(key, String(value)),
    removeItem: (key: string) => store.delete(key)
  });
  vi.stubGlobal('window', { location: { hash: '', pathname: '/', search: '' }, setTimeout: (fn: () => void) => fn() });
  vi.stubGlobal('MediaStream', FakeMediaStream);
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.resetModules();
  await installWebCallPortsForTest();
  const bus = await import('@voiceroom/call/engine/services/audio-bus');
  const { state } = await import('@voiceroom/call/engine/core/room-runtime.store');
  return { bus, state };
}

// A real (jsdom) audio element playing a live voice stream.
function voiceElement(): HTMLMediaElement {
  const element = document.createElement('audio');
  element.srcObject = new FakeMediaStream([new FakeMediaStreamTrack('voice', 'audio')]);
  return element;
}

test('a voice at or below 100% plays on its own element, outside the Web Audio mix', async () => {
  const { bus, state } = await loadBus();
  const element = voiceElement();
  assert.equal(bus.playVoiceElement(element, { muted: false, volume: 0.6 }), 'direct');
  assert.equal(element.muted, false);
  assert.equal(element.volume, 0.6);
  assert.equal(state.audioContext ?? null, null, 'no Web Audio graph is needed');
});

test('a boost above 100% moves the voice into the mix and silences the element', async () => {
  const { bus, state } = await loadBus();
  const element = voiceElement();
  assert.equal(bus.playVoiceElement(element, { muted: false, volume: 1.5 }), 'mixed');
  assert.equal(element.muted, true, 'the element must not be a second audible path');
  assert.equal(instanceOf(state.audioContext, FakeAudioContext, 'the bus context').sources, 1);

  // Back under 100% it returns to direct playback.
  assert.equal(bus.playVoiceElement(element, { muted: false, volume: 0.9 }), 'direct');
  assert.equal(element.muted, false);
});

test('master volume and output mute re-decide every voice', async () => {
  const { bus, state } = await loadBus({ 'voice-room:master-volume': '50' });
  const element = voiceElement();
  bus.playVoiceElement(element, { muted: false, volume: 1 });
  assert.equal(element.volume, 0.5);

  state.outputMuted = true;
  bus.syncAudioBusSettings();
  assert.equal(element.muted, true);

  state.outputMuted = false;
  globalThis.localStorage.setItem('voice-room:master-volume', '180');
  bus.syncAudioBusSettings();
  assert.equal(element.muted, true, 'a 180% master volume needs the mix');

  bus.releaseMediaStreamElement(element);
  element.muted = false;
  bus.syncAudioBusSettings();
  assert.equal(element.muted, false, 'a released element is no longer managed');
});

test('muting the output lets the confirmation cue finish before the master bus goes silent', async () => {
  const { bus, state } = await loadBus();
  const master = instanceOf(bus.getAudioBusGraph().master, FakeNode, 'the master bus');
  state.outputMuted = true;
  bus.syncAudioBusSettings({ muteDelayMs: 220 });
  assert.deepEqual(master.gain.scheduled, [
    [1, 0],
    [0, 0.22]
  ]);

  state.outputMuted = false;
  bus.syncAudioBusSettings({ muteDelayMs: 220 });
  assert.deepEqual(master.gain.scheduled, [[1, 0]], 'unmuting is immediate');
});

test('interface sounds go through their own bus input at the stored notification volume', async () => {
  const { bus } = await loadBus({ 'voice-room:notification-volume': '50' });
  const graph = bus.getAudioBusGraph();
  const sfx = instanceOf(graph.sfx, FakeNode, 'the sounds bus');
  bus.syncAudioBusSettings();
  assert.equal(bus.getAudioBusInput('sfx'), graph.sfx);
  assert.equal(sfx.gain.value, 0.5);
  assert.ok(
    sfx.connected.includes(instanceOf(graph.master, FakeNode, 'the master bus')),
    'sounds are mixed under the master volume'
  );
});

test('owner bus waits for a silent probe, fences direct voices and keeps the browser silent through a route fault', async () => {
  const { bus } = await loadBus({ 'voice-room:notification-volume': '50' });
  const graph = bus.getAudioBusGraph();
  Object.assign(graph.context, {
    sampleRate: 48000,
    resume: async () => {},
    audioWorklet: { addModule: async () => {} }
  });
  const instances: FakeWorklet[] = [];
  class FakeWorklet extends FakeNode {
    port: {
      close: () => void;
      postMessage: (result: string) => void;
      onmessage: ((event: { data: unknown }) => void) | null;
    } = {
      close: vi.fn(),
      postMessage: vi.fn(),
      onmessage: null
    };
    constructor() {
      super();
      instances.push(this);
    }
  }
  vi.stubGlobal('AudioWorkletNode', FakeWorklet);
  const audio = voiceElement();
  bus.playVoiceElement(audio, { muted: false, volume: 1 });
  const fault = vi.fn<Parameters<typeof bus.beginOwnerBrowserPlayout>[1]>();
  const send = vi.fn<Parameters<typeof bus.beginOwnerBrowserPlayout>[0]>(async () => true);
  const begin = bus.beginOwnerBrowserPlayout(send, fault);
  await vi.waitFor(() => assert.ok(instances[0]?.port.onmessage));
  const worklet = instances[0];
  assert.ok(worklet);
  assert.equal(audio.muted, false);
  const pcm = new Int16Array(1920);
  worklet.port.onmessage?.({ data: { pcm, time: 0 } });
  const route = await begin;
  const limiter = instanceOf(graph.limiter, FakeNode, 'the room limiter');
  assert.equal(limiter.connected[0], worklet);
  assert.equal(limiter.connected.length, 1);
  assert.equal(audio.muted, true);
  assert.equal(graph.sfx.gain.value, 0.5);
  await bus.syncAudioBusOutput();
  assert.equal(limiter.connected[0], worklet);
  assert.deepEqual(send.mock.calls, [[1, pcm]]);
  worklet.port.onmessage?.({ data: { pcm, time: -0.5 } });
  worklet.port.onmessage?.({ data: { pcm, time: 0 } });
  assert.deepEqual(send.mock.calls, [
    [1, pcm],
    [2, pcm]
  ]);
  worklet.port.onmessage?.({ data: { fault: 'playout-backpressure' } });
  assert.deepEqual(fault.mock.calls, [['playout-backpressure']]);
  assert.equal(worklet.connected.length, 0);
  assert.equal(audio.muted, true);
  await route.stop();
  await route.stop();
  assert.equal(limiter.connected[0], graph.context.destination);
  assert.equal(audio.muted, false);
});

test('unsupported output rate rejects before moving browser audio or sending any PCM', async () => {
  const { bus } = await loadBus();
  const graph = bus.getAudioBusGraph();
  Object.assign(graph.context, { sampleRate: 44100 });
  await bus.syncAudioBusOutput();
  const send = vi.fn<Parameters<typeof bus.beginOwnerBrowserPlayout>[0]>();
  const fault = vi.fn<Parameters<typeof bus.beginOwnerBrowserPlayout>[1]>();
  await assert.rejects(bus.beginOwnerBrowserPlayout(send, fault), /Unsupported owner playout format/);
  const limiter = instanceOf(graph.limiter, FakeNode, 'the room limiter');
  assert.equal(limiter.connected[0], graph.context.destination);
  assert.equal(send.mock.calls.length, 0);
  assert.equal(fault.mock.calls.length, 0);
});
