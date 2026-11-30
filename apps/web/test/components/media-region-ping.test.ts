import { afterEach, expect, test, vi } from 'vitest';
import { measureStunRtt } from '@/features/room/media-region-ping';

type CandidateHandler = ((event: { candidate: { candidate: string } | null }) => void) | null;

class FakePeerConnection {
  static instances: FakePeerConnection[] = [];
  static nextCandidate = 'candidate:1 1 udp 1 198.51.100.8 7882 typ srflx';
  onicecandidate: CandidateHandler = null;
  iceServers: string;
  closed = false;

  constructor(config: { iceServers: { urls: string }[] }) {
    this.iceServers = config.iceServers[0]?.urls ?? '';
    FakePeerConnection.instances.push(this);
  }

  createDataChannel(): void {}

  async createOffer(): Promise<{ type: string; sdp: string }> {
    return { type: 'offer', sdp: '' };
  }

  async setLocalDescription(): Promise<void> {
    const candidate = FakePeerConnection.nextCandidate;
    queueMicrotask(() => this.onicecandidate?.({ candidate: { candidate } }));
  }

  close(): void {
    this.closed = true;
  }
}

afterEach(() => {
  FakePeerConnection.instances = [];
  FakePeerConnection.nextCandidate = 'candidate:1 1 udp 1 198.51.100.8 7882 typ srflx';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test('a srflx candidate reports the round trip and a host candidate does not', async () => {
  vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
  const rtt = await measureStunRtt('stun:198.51.100.8:7882', new AbortController().signal);
  expect(rtt).toBeGreaterThan(0);
  expect(FakePeerConnection.instances[0]?.iceServers).toBe('stun:198.51.100.8:7882');
  expect(FakePeerConnection.instances[0]?.closed).toBe(true);

  FakePeerConnection.nextCandidate = 'candidate:1 1 udp 1 10.0.0.4 9 typ host';
  const controller = new AbortController();
  const pending = measureStunRtt('stun:203.0.113.10:7882', controller.signal);
  controller.abort();
  expect(await pending).toBeNull();
});

test('an aborted probe never opens a connection', async () => {
  vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
  const controller = new AbortController();
  controller.abort();
  expect(await measureStunRtt('stun:198.51.100.8:7882', controller.signal)).toBeNull();
  expect(FakePeerConnection.instances).toEqual([]);
});

test('a silent STUN endpoint reports no answer before the next two-second poll', async () => {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), milliseconds);
    return controller.signal;
  });
  vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
  FakePeerConnection.nextCandidate = 'candidate:1 1 udp 1 10.0.0.4 9 typ host';

  const result = vi.fn();
  void measureStunRtt('stun:203.0.113.10:3478', new AbortController().signal).then(result);
  await vi.advanceTimersByTimeAsync(1999);
  expect(result).toHaveBeenCalledExactlyOnceWith(null);
  expect(FakePeerConnection.instances[0]?.closed).toBe(true);
});
