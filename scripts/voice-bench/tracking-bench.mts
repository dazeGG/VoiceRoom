import { performance } from 'node:perf_hooks';
import { noteVoiceReport, type VoicePeer } from '../../apps/api/src/realtime/voice-track.ts';

export function runTrackingBench(
  size = 8,
  rounds = 100
): { size: number; rounds: number; reports: number; elapsedMs: number } {
  if (!Number.isInteger(size) || size < 2 || !Number.isInteger(rounds) || rounds < 1)
    throw new Error('Invalid benchmark dimensions');
  const peers = new Map<string, VoicePeer>(Array.from({ length: size }, (_, i) => [`p${i}`, { id: `p${i}` }]));
  const start = performance.now();
  for (let round = 0; round < rounds; round++) {
    for (const peer of peers.values()) {
      const heard = [...peers.keys()]
        .filter((id) => id !== peer.id)
        .map((peerId) => ({ peerId, packets: 150, lost: 3, concealedSamples: 2880, gaps: 1 }));
      noteVoiceReport(
        peers,
        peer,
        { rttMs: 40, jitterBufferMs: 30, uplink: { packets: 150, lost: 0 }, transport: 'udp', heard },
        round * 3000
      );
    }
  }
  return { size, rounds, reports: size * rounds, elapsedMs: Math.round((performance.now() - start) * 100) / 100 };
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('/tracking-bench.mts'))
  console.log(JSON.stringify(runTrackingBench(), null, 2));
