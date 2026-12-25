import test from 'node:test';
import assert from 'node:assert/strict';
import type { VoicePoll } from '@voiceroom/shared/contracts/realtime';
import type { SpeechWatchStream } from '@voiceroom/shared/contracts/voice-measurements';
import { RetainedVoiceShadow } from '@voiceroom/shared/contracts/voice-diagnostics';
import { Value } from 'typebox/value';
import { noteMicChange, noteVoiceReport, type PeerVoice } from '../../../src/realtime/voice-track.ts';

interface Peer {
  id: string;
  voice?: PeerVoice | undefined;
}
type Judged = Partial<Omit<SpeechWatchStream, 'peerId'>>;

const room = (...ids: string[]) => new Map<string, Peer>(ids.map((id) => [id, { id }]));

function send(
  peers: Map<string, Peer>,
  from: string,
  at: number,
  heard: Record<string, Judged> | null,
  { uplinkLost = 0, lost = 0 } = {}
) {
  const peer = peers.get(from);
  assert.ok(peer);
  const names = Object.entries(heard ?? {});
  const poll: Pick<
    VoicePoll,
    'rttMs' | 'jitterBufferMs' | 'uplink' | 'transport' | 'heard' | 'receiveEngine' | 'diagnostics'
  > = {
    rttMs: 40,
    jitterBufferMs: 30,
    uplink: { packets: 150, lost: uplinkLost },
    transport: 'udp',
    receiveEngine: 'browser',
    heard: names.map(([peerId]) => ({ peerId, packets: 150, lost, concealedSamples: 0, gaps: 0 })),
    diagnostics: {
      version: 1,
      elapsedMs: 3000,
      continuity: 'continuous',
      ...(heard && {
        speech: names.map(([peerId, judged]) => ({
          peerId,
          ticks: 3,
          unstable: 0,
          bad: 0,
          vanished: 0,
          peakShortMs: 0,
          peakLongMs: 0,
          ...judged
        }))
      })
    }
  };
  const changes = noteVoiceReport(peers, peer, poll, at);
  return { changes, watch: peer.voice?.minutes.at(-1)?.shadow?.watch };
}

test('the watch is summed beside the live verdict, which it never changes', () => {
  const peers = room('ann', 'bob');
  send(peers, 'ann', 0, { bob: {} });
  const { changes, watch } = send(peers, 'ann', 3000, { bob: { bad: 2, unstable: 1, peakShortMs: 310 } });
  assert.deepEqual(changes, []);
  assert.equal(peers.get('ann')?.voice?.verdict?.level, 'good');
  assert.deepEqual(watch, {
    version: 1,
    ticks: 6,
    unstable: 1,
    bad: 2,
    vanished: 0,
    peakShortMs: 310,
    peakLongMs: 0,
    hearsBadly: 1,
    heardBadly: 0,
    compared: {
      good: { good: 1, unstable: 0, bad: 1 },
      unstable: { good: 0, unstable: 0, bad: 0 },
      bad: { good: 0, unstable: 0, bad: 0 }
    }
  });
  assert.ok(Value.Check(RetainedVoiceShadow, peers.get('ann')?.voice?.minutes[0]?.shadow));
});

test('a speaker most listeners hear badly is heard badly; they do not hear badly themselves', () => {
  const peers = room('ann', 'bob', 'eve');
  send(peers, 'bob', 0, { ann: { bad: 1 }, eve: {} });
  assert.equal(send(peers, 'eve', 10, { ann: { bad: 1 }, bob: {} }).watch?.hearsBadly, 0);
  const ann = send(peers, 'ann', 20, { bob: {}, eve: {} }).watch;
  assert.equal(ann?.heardBadly, 1);
  assert.equal(ann?.hearsBadly, 0);
});

test('a listener who hears everyone badly hears badly, and nobody else is blamed', () => {
  const peers = room('ann', 'bob', 'eve');
  send(peers, 'bob', 0, { ann: {}, eve: {} });
  send(peers, 'eve', 10, { ann: {}, bob: {} });
  assert.equal(send(peers, 'ann', 20, { bob: { unstable: 2 }, eve: { vanished: 1 } }).watch?.hearsBadly, 1);
  assert.equal(send(peers, 'bob', 3000, { ann: {}, eve: {} }).watch?.heardBadly, 0);
});

test('between two people the speaker is at fault when its own line lost it, or stopped with its reports', () => {
  const lossy = room('ann', 'bob');
  send(lossy, 'bob', 0, { ann: {} }, { uplinkLost: 15 });
  assert.equal(send(lossy, 'ann', 10, { bob: { bad: 1 } }, { lost: 15 }).watch?.hearsBadly, 0);
  assert.equal(send(lossy, 'bob', 20, { ann: {} }, { uplinkLost: 15 }).watch?.heardBadly, 1);

  const gone = room('ann', 'bob');
  send(gone, 'bob', 0, { ann: {} });
  assert.equal(send(gone, 'ann', 3000, { bob: { vanished: 1 } }).watch?.hearsBadly, 1, 'it still reports');
  assert.equal(send(gone, 'ann', 6000, { bob: { vanished: 3 } }).watch?.hearsBadly, 1, 'it does not any more');
});

test('a microphone being switched and a client without the watch are not judged', () => {
  const peers = room('ann', 'bob');
  const bob = peers.get('bob');
  assert.ok(bob);
  noteMicChange(bob, 1000);
  assert.equal(send(peers, 'ann', 3000, { bob: { bad: 1 } }).watch, undefined);
  assert.equal(send(peers, 'ann', 6000, null).watch, undefined);
  assert.equal(send(peers, 'ann', 9000, { bob: { bad: 1 } }).watch?.bad, 1);
});
