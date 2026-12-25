// One replay: two peer connections in a headless Chromium page, their media
// through the relay, the listener's playout recorded and its stats sampled.
// The audio settings follow the microphone publication (local-publications.ts):
// Opus 64 kbit/s with high priority, DTX, RED, 20 ms frames, no playout delay.

import { MICROPHONE_AUDIO_BITRATE } from './production.mts';
import { createRelay, type Endpoint, type PacketLog, type Relay } from './relay.mts';
import type { Schedule } from './schedule.mts';
import type { Sample } from './tracker.mts';
import type { BrowserContext, Page } from '@playwright/test';

/** Silence before the speech, for the connection and the first polls; after it, to hear the tail out. */
const LEAD_S = 7;
const TAIL_S = 2;
const SAMPLE_EVERY_MS = 100;

export interface Negotiated {
  opusFmtp: string;
  redFmtp: string;
  nack: boolean;
  codec: string;
}

export interface Capture {
  /** The listener's playout from the start of the speech, 48 kHz mono. */
  recording: Int16Array;
  samples: Sample[];
  packets: PacketLog[];
  packetKinds: Relay['kinds'];
  negotiated: Negotiated;
}

/** The first IPv4 host candidate, and the SDP with it replaced by the relay. */
export function relayCandidate(sdp: string, port: number): { sdp: string; real: Endpoint } {
  const lines = sdp.split('\r\n');
  const pattern = /^(a=candidate:\S+ 1 udp \d+ )(\d+\.\d+\.\d+\.\d+) (\d+)( typ host.*)$/i;
  const index = lines.findIndex((line) => pattern.test(line));
  const match = pattern.exec(lines[index] ?? '');
  if (!match) throw new Error('no IPv4 host candidate in the SDP');
  const [, head = '', address = '', realPort = '', tail = ''] = match;
  const kept = lines.filter((line, i) => i === index || !line.startsWith('a=candidate:'));
  return {
    sdp: kept.map((line) => (line === lines[index] ? `${head}${address} ${port}${tail}` : line)).join('\r\n'),
    real: { address, port: Number(realPort) }
  };
}

/** What LiveKit's server answers a DTX publication with, and the bitrate livekit-client adds. */
export function publishFmtp(sdp: string): string {
  return sdp.replace(
    /^(a=fmtp:\d+ (?=.*useinbandfec).*)$/m,
    `$1;usedtx=1;maxaveragebitrate=${MICROPHONE_AUDIO_BITRATE}`
  );
}

async function offer(page: Page, speechBase64: string): Promise<string> {
  return page.evaluate(
    async ([speech, bitrate]) => {
      const context = new AudioContext({ sampleRate: 48_000 });
      await context.resume();
      const file = Uint8Array.from(atob(speech), (c) => c.charCodeAt(0));
      const buffer = await context.decodeAudioData(file.buffer);
      const destination = context.createMediaStreamDestination();
      destination.channelCount = 1;
      const speaker = new RTCPeerConnection();
      const listener = new RTCPeerConnection();
      const [track] = destination.stream.getAudioTracks();
      if (!track) throw new Error('no audio track');
      const transceiver = speaker.addTransceiver(track, {
        direction: 'sendonly',
        sendEncodings: [{ maxBitrate: bitrate, priority: 'high' }]
      });
      const codecs = RTCRtpSender.getCapabilities('audio')?.codecs ?? [];
      const red = (codec: { mimeType: string }) => /\/red$/i.test(codec.mimeType);
      transceiver.setCodecPreferences([...codecs.filter(red), ...codecs.filter((codec) => !red(codec))]);
      const gathered = (connection: RTCPeerConnection) =>
        new Promise<void>((done) => {
          const check = () => connection.iceGatheringState === 'complete' && done();
          connection.addEventListener('icegatheringstatechange', check);
          check();
        });
      const chunks: Bench['chunks'] = [];
      const samples: Sample[] = [];
      window.bench = { context, buffer, destination, speaker, listener, gathered, chunks, samples, start: 0, timer: 0 };
      const worklet = `registerProcessor('tap', class extends AudioWorkletProcessor {
        process([input]) {
          if (input[0]) this.port.postMessage({ frame: currentFrame, data: input[0].slice() });
          return true;
        }
      });`;
      await context.audioWorklet.addModule(URL.createObjectURL(new Blob([worklet], { type: 'text/javascript' })));
      listener.addEventListener('track', ({ track: received }) => {
        const stream = new MediaStream([received]);
        // Chrome plays a remote track into WebAudio only while an element pulls it too.
        const element = new Audio();
        element.muted = true;
        element.srcObject = stream;
        void element.play();
        const tap = new AudioWorkletNode(context, 'tap', { channelCount: 1, channelCountMode: 'explicit' });
        tap.port.onmessage = ({ data }: MessageEvent<Bench['chunks'][number]>) => chunks.push(data);
        context.createMediaStreamSource(stream).connect(tap).connect(context.destination);
      });
      await speaker.setLocalDescription(await speaker.createOffer());
      await gathered(speaker);
      return speaker.localDescription?.sdp ?? '';
    },
    [speechBase64, MICROPHONE_AUDIO_BITRATE] as const
  );
}

async function answer(page: Page, sdp: string): Promise<string> {
  return page.evaluate(async (offered) => {
    const { listener, gathered } = window.bench;
    await listener.setRemoteDescription({ type: 'offer', sdp: offered });
    await listener.setLocalDescription(await listener.createAnswer());
    await gathered(listener);
    return listener.localDescription?.sdp ?? '';
  }, sdp);
}

interface Bench {
  start: number;
  samples: Sample[];
  timer: number;
  context: AudioContext;
  buffer: AudioBuffer;
  destination: MediaStreamAudioDestinationNode;
  speaker: RTCPeerConnection;
  listener: RTCPeerConnection;
  gathered: (connection: RTCPeerConnection) => Promise<void>;
  chunks: { frame: number; data: Float32Array }[];
}

declare global {
  interface Window {
    bench: Bench;
  }
}

export async function capture(
  context: BrowserContext,
  speech: Buffer,
  schedule: Schedule,
  address: string
): Promise<Capture> {
  const relay = await createRelay(address, schedule);
  const page = await context.newPage();
  try {
    // A secure origin for AudioWorklet, served from here: nothing leaves the machine.
    await page.route('https://bench.invalid/', (route) => route.fulfill({ contentType: 'text/html', body: '<html>' }));
    await page.goto('https://bench.invalid/');
    const offered = relayCandidate(await offer(page, speech.toString('base64')), relay.listenerPort);
    const answered = relayCandidate(await answer(page, offered.sdp), relay.speakerPort);
    relay.connect(offered.real, answered.real);
    const toSpeaker = publishFmtp(answered.sdp);
    await page.evaluate(async (sdp) => {
      const { speaker } = window.bench;
      await speaker.setRemoteDescription({ type: 'answer', sdp });
      await new Promise<void>((done, fail) => {
        const check = () => {
          if (speaker.connectionState === 'connected') done();
          if (speaker.connectionState === 'failed') fail(new Error('the peers did not connect through the relay'));
        };
        speaker.addEventListener('connectionstatechange', check);
        check();
        setTimeout(() => fail(new Error('the peers did not connect in 15 s')), 15_000);
      });
    }, toSpeaker);

    // Sampling starts with the silence; the speech is scheduled on the audio clock.
    await page.evaluate(
      ([lead, every]) => {
        const bench = window.bench;
        const start = bench.context.currentTime + lead;
        const read = async (connection: RTCPeerConnection) => {
          const kept: Record<string, unknown>[] = [];
          (await connection.getStats()).forEach((stat: Record<string, unknown>) => {
            if (
              ['inbound-rtp', 'outbound-rtp', 'remote-inbound-rtp', 'candidate-pair', 'codec'].includes(
                String(stat.type)
              ) &&
              (stat.kind === undefined || stat.kind === 'audio')
            )
              kept.push(stat);
          });
          return kept;
        };
        bench.timer = window.setInterval(() => {
          const atMs = Math.round((bench.context.currentTime - start) * 1000);
          void Promise.all([read(bench.listener), read(bench.speaker)]).then(([listener, speaker]) =>
            bench.samples.push({ atMs, listener, speaker })
          );
        }, every);
        const source = bench.context.createBufferSource();
        source.buffer = bench.buffer;
        source.connect(bench.destination);
        source.start(start);
        bench.start = start;
      },
      [LEAD_S, SAMPLE_EVERY_MS] as const
    );
    // Arm the relay just before the speech: the next voiced packet is its start.
    await page.waitForTimeout((LEAD_S - 0.5) * 1000);
    relay.arm();
    const seconds = await page.evaluate(() => window.bench.buffer.duration);
    await page.waitForTimeout((0.5 + seconds + TAIL_S) * 1000);

    const result = await page.evaluate(() => {
      const bench = window.bench;
      clearInterval(bench.timer);
      const from = Math.round(bench.start * 48_000);
      const last = bench.chunks.at(-1);
      if (!last) throw new Error('nothing was recorded');
      const pcm = new Int16Array(last.frame + last.data.length - from);
      for (const { frame, data } of bench.chunks)
        for (let i = 0; i < data.length; i++) {
          const at = frame + i - from;
          if (at >= 0) pcm[at] = Math.max(-32768, Math.min(32767, Math.round((data[i] ?? 0) * 32768)));
        }
      const bytes = new Uint8Array(pcm.buffer);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 32_768) binary += String.fromCharCode(...bytes.subarray(i, i + 32_768));
      return {
        recording: btoa(binary),
        samples: bench.samples,
        local: bench.speaker.localDescription?.sdp ?? '',
        remote: bench.speaker.remoteDescription?.sdp ?? ''
      };
    });
    const raw = Buffer.from(result.recording, 'base64');
    const inbound = result.samples.at(-1)?.listener ?? [];
    const codecId = inbound.find((stat) => stat.type === 'inbound-rtp')?.codecId;
    const codec = inbound.find((stat) => stat.id === codecId)?.mimeType;
    const fmtp = (name: string) => {
      const payload = new RegExp(`a=rtpmap:(\\d+) ${name}/`, 'i').exec(result.remote)?.[1];
      return new RegExp(`a=fmtp:${payload} (.*)`).exec(result.remote)?.[1] ?? '';
    };
    return {
      recording: new Int16Array(raw.buffer, raw.byteOffset, raw.length / 2).slice(),
      samples: result.samples,
      packets: relay.packets,
      packetKinds: relay.kinds,
      negotiated: {
        opusFmtp: fmtp('opus'),
        redFmtp: fmtp('red'),
        nack: /a=rtcp-fb:(111|63) nack/.test(result.remote),
        codec: typeof codec === 'string' ? codec : ''
      }
    };
  } finally {
    await page.close();
    relay.close();
  }
}
