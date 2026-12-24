// A UDP relay between the two peers, on the address their candidates name.
// Everything passes untouched except the speaker's audio RTP, which follows the
// schedule once the speech starts.

import dgram from 'node:dgram';
import { classifyPacket, parseRtp, type PacketKind } from './packets.mts';
import { SLOT_MS, type Schedule } from './schedule.mts';

const SAMPLES_PER_SLOT = 48 * SLOT_MS;
/** Payloads above this carry sound: DTX comfort packets are tens of bytes, RED speech hundreds. */
const VOICED_BYTES = 150;

export interface PacketLog {
  slot: number;
  payloadType: number;
  bytes: number;
  action: 'pass' | 'drop' | 'delay';
}

export interface Relay {
  /** The port the speaker sends to, standing in for the listener, and the other way round. */
  speakerPort: number;
  listenerPort: number;
  connect(speaker: Endpoint, listener: Endpoint): void;
  /** From now on the next voiced packet is the start of the speech: slot 0. */
  arm(): void;
  packets: PacketLog[];
  kinds: Record<PacketKind, number>;
  close(): void;
}

export interface Endpoint {
  address: string;
  port: number;
}

const bind = (address: string) =>
  new Promise<dgram.Socket>((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    socket.once('error', reject);
    socket.bind(0, address, () => resolve(socket));
  });

export async function createRelay(address: string, schedule: Schedule): Promise<Relay> {
  const fromSpeaker = await bind(address);
  const fromListener = await bind(address);
  const actions = new Map(schedule.actions.map((action) => [action.slot, action]));
  let speaker: Endpoint | undefined;
  let listener: Endpoint | undefined;
  let armed = false;
  let origin: number | undefined;
  let released = 0;
  const timers = new Set<NodeJS.Timeout>();
  const packets: PacketLog[] = [];
  const kinds: Record<PacketKind, number> = { stun: 0, dtls: 0, rtp: 0, rtcp: 0, other: 0 };

  const forward = (data: Buffer) => {
    if (listener) fromListener.send(data, listener.port, listener.address);
  };
  fromSpeaker.on('message', (data) => {
    kinds[classifyPacket(data)]++;
    const rtp = parseRtp(data);
    if (!rtp) {
      forward(data);
      return;
    }
    if (armed && origin === undefined && rtp.payloadBytes > VOICED_BYTES) origin = rtp.timestamp;
    if (origin === undefined) {
      forward(data);
      return;
    }
    const slot = Math.round(((rtp.timestamp - origin) | 0) / SAMPLES_PER_SLOT);
    const action = actions.get(slot);
    packets.push({ slot, payloadType: rtp.payloadType, bytes: rtp.payloadBytes, action: action?.kind ?? 'pass' });
    if (action?.kind === 'drop') return;
    const now = performance.now();
    // A delayed packet holds back those behind it: a queue, not reordering.
    const due = Math.max(now + (action?.kind === 'delay' ? action.delayMs : 0), released);
    released = due;
    if (due <= now) {
      forward(data);
      return;
    }
    const timer = setTimeout(() => {
      timers.delete(timer);
      forward(data);
    }, due - now);
    timers.add(timer);
  });
  fromListener.on('message', (data) => {
    if (speaker) fromSpeaker.send(data, speaker.port, speaker.address);
  });

  return {
    speakerPort: fromSpeaker.address().port,
    listenerPort: fromListener.address().port,
    connect(speakerAt, listenerAt) {
      speaker = speakerAt;
      listener = listenerAt;
    },
    arm: () => {
      armed = true;
    },
    packets,
    kinds,
    close() {
      for (const timer of timers) clearTimeout(timer);
      fromSpeaker.close();
      fromListener.close();
    }
  };
}
