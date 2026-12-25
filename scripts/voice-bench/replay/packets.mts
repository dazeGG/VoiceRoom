// What a datagram between two WebRTC peers is (RFC 7983 and RFC 5761). Only
// speaker-to-listener RTP may ever be impaired: STUN, DTLS and RTCP keep the
// connection and its statistics alive.

export type PacketKind = 'stun' | 'dtls' | 'rtp' | 'rtcp' | 'other';

export function classifyPacket(data: Uint8Array): PacketKind {
  const first = data[0];
  const second = data[1];
  if (first === undefined || second === undefined) return 'other';
  if (first <= 3) return 'stun';
  if (first >= 20 && first <= 63) return 'dtls';
  if (first < 128 || first > 191) return 'other';
  // RTCP packet types 192..223 sit where an RTP marker bit plus payload type would.
  return second >= 192 && second <= 223 ? 'rtcp' : 'rtp';
}

export interface RtpHeader {
  payloadType: number;
  sequence: number;
  timestamp: number;
  /** Bytes after the header and its extension; SRTP leaves the header in the clear. */
  payloadBytes: number;
}

export function parseRtp(data: Uint8Array): RtpHeader | null {
  if (classifyPacket(data) !== 'rtp' || data.length < 12) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const csrc = (view.getUint8(0) & 0x0f) * 4;
  let header = 12 + csrc;
  if (view.getUint8(0) & 0x10) {
    if (data.length < header + 4) return null;
    header += 4 + view.getUint16(header + 2) * 4;
  }
  if (data.length < header) return null;
  return {
    payloadType: view.getUint8(1) & 0x7f,
    sequence: view.getUint16(2),
    timestamp: view.getUint32(4),
    payloadBytes: data.length - header
  };
}
