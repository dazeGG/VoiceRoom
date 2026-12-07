import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(`${import.meta.dirname}/../../assets/desktop-audio-source.worklet.js`, 'utf8');
type Processor = { process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean };
function harness(channels: number, sampleRate: number) {
  let ctor: (new (options: object) => Processor) | undefined;
  const port: { onmessage?: (event: { data: unknown }) => void } = {};
  vm.runInNewContext(source, {
    AudioWorkletProcessor: class {
      port = port;
    },
    Float32Array,
    sampleRate,
    registerProcessor: (name: string, value: typeof ctor) => {
      if (name === 'voice-room-desktop-audio-source') ctor = value;
    }
  });
  if (!ctor) throw new Error('processor not registered');
  const processor = new ctor({ processorOptions: { channels } });
  return {
    post: (samples: number[]) => port.onmessage?.({ data: { type: 'samples', samples: new Float32Array(samples) } }),
    read: (frames: number) => {
      const output = Array.from({ length: channels }, () => new Float32Array(frames));
      processor.process([], [output]);
      return output.map((channel) => Array.from(channel));
    }
  };
}

test('retains only the newest half second, including after partial consumption', () => {
  const audio = harness(2, 8);
  audio.post([1, 11, 2, 12, 3, 13]);
  expect(audio.read(1)).toEqual([[1], [11]]);
  audio.post([4, 14, 5, 15, 6, 16]);
  expect(audio.read(5)).toEqual([
    [3, 4, 5, 6, 0],
    [13, 14, 15, 16, 0]
  ]);
});

test('uses sample rate and channel count for its frame budget', () => {
  const audio = harness(1, 4);
  audio.post([1, 2, 3, 4]);
  expect(audio.read(3)).toEqual([[3, 4, 0]]);
});

test('overflow discards whole old chunks and part of the next, then drains to silence', () => {
  const audio = harness(2, 8);
  audio.post([1, 11]);
  audio.post([2, 12, 3, 13]);
  audio.post([4, 14, 5, 15, 6, 16]);
  expect(audio.read(5)).toEqual([
    [3, 4, 5, 6, 0],
    [13, 14, 15, 16, 0]
  ]);
  audio.post([7, 17, 8, 18]);
  expect(audio.read(3)).toEqual([
    [7, 8, 0],
    [17, 18, 0]
  ]);
});

function ownerWorklet() {
  let ctor: (new () => Processor) | undefined;
  type Packet = { pcm?: Int16Array; time?: number; fault?: string };
  const packets: Packet[] = [];
  const port: { onmessage?: (event: { data: unknown }) => void; postMessage: (packet: Packet) => void } = {
    postMessage: (packet: Packet) => packets.push(packet)
  };
  vm.runInNewContext(source, {
    AudioWorkletProcessor: class {
      port = port;
    },
    currentTime: 1,
    Int16Array,
    registerProcessor: (name: string, value: typeof ctor) => {
      if (name === 'voice-room-owner-playout') ctor = value;
    }
  });
  if (!ctor) throw new Error('owner processor not registered');
  const processor = new ctor();
  const render = (frames: number, left = 0, right = 0) => {
    const output = [new Float32Array(frames), new Float32Array(frames)];
    const running = processor.process(
      [[new Float32Array(frames).fill(left), new Float32Array(frames).fill(right)]],
      [output]
    );
    expect(output.every((channel) => channel.every((sample) => sample === 0))).toBe(true);
    return running;
  };
  return { render, packets, accept: () => port.onmessage?.({ data: 'accepted' }) };
}

test('probes once, sends only idle heartbeats and interleaves clipped audible stereo across render quanta', () => {
  const sink = ownerWorklet();
  sink.render(960);
  for (let i = 0; i < 80; i++) sink.render(960);
  expect(sink.packets).toHaveLength(1);
  sink.accept();
  sink.render(960 * 9);
  expect(sink.packets).toHaveLength(1);
  sink.render(960);
  expect(sink.packets).toHaveLength(2);
  sink.render(128, -1.5, 1.5);
  sink.render(832, 0.25, -0.5);
  expect(sink.packets).toHaveLength(3);
  const pcm = sink.packets[2]?.pcm;
  expect(pcm?.length).toBe(1920);
  expect(pcm?.slice(254, 258)).toEqual(Int16Array.from([-32768, 32767, 8192, -16384]));
});

test('short credit starvation drops unposted packets and resumes with fresh audio', () => {
  const sink = ownerWorklet();
  sink.render(960);
  sink.accept();
  for (let i = 0; i < 4; i++) expect(sink.render(960, 1)).toBe(true);
  for (let i = 0; i < 9; i++) expect(sink.render(960, -1)).toBe(true);
  expect(sink.packets).toHaveLength(5);
  sink.accept();
  expect(sink.render(960, 0.25)).toBe(true);
  expect(sink.packets.at(-1)?.pcm?.[0]).toBe(8192);
  for (let i = 0; i < 9; i++) expect(sink.render(960, 1)).toBe(true);
  expect(sink.render(960, 1)).toBe(false);
  expect(sink.packets).toHaveLength(7);
  expect(sink.packets.at(-1)).toEqual({ fault: 'playout-backpressure' });
});
