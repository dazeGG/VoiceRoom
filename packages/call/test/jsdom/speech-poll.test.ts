// The one-second watch over everyone's microphone, as it reaches the stats poll.

import { afterEach, expect, test, vi } from 'vitest';
import type { VoicePoll } from '@voiceroom/shared/contracts/realtime';
import { freshImport } from '../../../../apps/web/test/helpers/fresh-module';

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.useRealTimers();
  vi.doUnmock('@/entities/room/room-realtime');
});

/** A microphone whose counters grow by the clock; `made` ms of speech were made up so far. */
function microphone(name: string) {
  const counts = { packets: 0, made: 0, sending: true };
  const publication = {
    source: 'microphone',
    isMuted: false,
    isEnabled: true,
    track: {
      getRTCStatsReport: async () => {
        if (counts.sending) counts.packets += 50;
        const entry = {
          id: name,
          type: 'inbound-rtp',
          kind: 'audio',
          ssrc: 1,
          timestamp: Date.now(),
          packetsReceived: counts.packets,
          concealedSamples: counts.made * 48,
          silentConcealedSamples: 0
        };
        return { forEach: (callback: (value: unknown) => void) => callback(entry) };
      }
    }
  };
  return { counts, publication };
}

async function call(microphones: Record<string, ReturnType<typeof microphone>>) {
  vi.useFakeTimers();
  const polls: Pick<VoicePoll, 'diagnostics'>[] = [];
  vi.doMock('@/entities/room/room-realtime', () => ({
    updateVoicePeer: () => {},
    reportVoicePoll: (payload: (typeof polls)[number]) => polls.push(payload)
  }));
  const stats = await freshImport(() => import('@voiceroom/call/engine/room/stats'));
  const { state } = await import('@voiceroom/call/engine/core/room-runtime.store');
  Object.assign(state, {
    joined: true,
    localMicPublication: null,
    peers: new Map(
      Object.entries(microphones).map(([id, { publication }]) => [
        id,
        { livekitParticipant: { audioTrackPublications: new Map([[id, publication]]) } }
      ])
    )
  });
  stats.startPeerLatencyStats();
  stops.push(() => stats.stopPeerLatencyStats());
  const second = () => vi.advanceTimersByTimeAsync(1000);
  await vi.advanceTimersByTimeAsync(500);
  const speech = () => polls.flatMap((poll) => poll.diagnostics?.speech ?? []);
  /** What every poll so far said of one speaker, added up. */
  const heardOf = (peerId: string) =>
    speech()
      .filter((stream) => stream.peerId === peerId)
      .reduce(
        (sum, { ticks, unstable, bad, vanished }) => ({
          ticks: sum.ticks + ticks,
          unstable: sum.unstable + unstable,
          bad: sum.bad + bad,
          vanished: sum.vanished + vanished
        }),
        { ticks: 0, unstable: 0, bad: 0, vanished: 0 }
      );
  return { second, heardOf };
}

test('a lost word and a vanished voice reach the poll, each under its own speaker', async () => {
  const ann = microphone('ann');
  const bob = microphone('bob');
  const { second, heardOf } = await call({ ann, bob });
  for (let i = 0; i < 4; i++) await second();
  ann.counts.made += 310;
  bob.counts.sending = false;
  for (let i = 0; i < 9; i++) await second();
  // Red while the word is within two seconds, yellow while it is within five.
  expect(heardOf('ann')).toMatchObject({ bad: 2, unstable: 3, vanished: 0 });
  // The first second without packets can still be a pause.
  expect(heardOf('bob')).toMatchObject({ bad: 0, unstable: 0, vanished: 6 });
});

test('a muted or switched off microphone is not a vanished one', async () => {
  const ann = microphone('ann');
  const bob = microphone('bob');
  const { second, heardOf } = await call({ ann, bob });
  for (let i = 0; i < 4; i++) await second();
  ann.counts.sending = false;
  ann.publication.isMuted = true;
  bob.counts.sending = false;
  bob.publication.isEnabled = false;
  for (let i = 0; i < 9; i++) await second();
  for (const name of ['ann', 'bob']) {
    expect(heardOf(name).ticks).toBeGreaterThan(0);
    expect(heardOf(name)).toMatchObject({ unstable: 0, bad: 0, vanished: 0 });
  }
});
