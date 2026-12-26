import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import type { reportVoicePoll } from '@/entities/room/room-realtime';
import { freshImport, stubWindow } from '../../../../apps/web/test/helpers/fresh-module';

type Entry = { id: string } & Record<string, unknown>;
const report = (entries: Entry[]) => ({
  forEach: (callback: (value: unknown) => void) => entries.forEach((entry) => callback(entry))
});
const outbound = (sent: number, rtt = 0.05) =>
  report([
    { id: 'out', type: 'outbound-rtp', kind: 'audio', packetsSent: sent },
    { id: 'remote', type: 'remote-inbound-rtp', kind: 'audio', packetsLost: 0 },
    {
      id: 'pair',
      type: 'candidate-pair',
      state: 'succeeded',
      selected: true,
      timestamp: sent * 10,
      responsesReceived: sent,
      currentRoundTripTime: rtt
    }
  ]);
const inbound = (received: number) =>
  report([{ id: 'in', type: 'inbound-rtp', kind: 'audio', packetsReceived: received, packetsLost: 0 }]);
const video = (seconds: number) =>
  report([
    {
      id: 'video',
      type: 'outbound-rtp',
      kind: 'video',
      qualityLimitationDurations: { none: seconds, cpu: 0 }
    }
  ]);

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.doUnmock('@/entities/room/room-realtime');
});

async function loadPoll() {
  vi.useFakeTimers();
  const polls: Array<Parameters<typeof reportVoicePoll>[0]> = [];
  vi.doMock('@/entities/room/room-realtime', () => ({
    updateVoicePeer: () => {},
    reportVoicePoll: (payload: Parameters<typeof reportVoicePoll>[0]) => polls.push(payload)
  }));
  const stats = await freshImport(() => import('@voiceroom/call/engine/room/stats'));
  const { state } = await import('@voiceroom/call/engine/core/room-runtime.store');
  const strain = await import('@voiceroom/call/engine/room/call-strain');
  const noteStrain = vi.spyOn(strain, 'noteCallStrain');
  Object.assign(state, { joined: true, roomId: 'first', peerId: 'self', sessionToken: 'session-one' });
  onTestFinished(stats.stopPeerLatencyStats);
  return { stats, state, polls, noteStrain };
}

test('a slow stats request stays single-flight across timer ticks and polling resumes after it settles', async () => {
  const { stats, state, polls } = await loadPoll();
  const pending = Promise.withResolvers<ReturnType<typeof report>>();
  const read = vi.fn(() => pending.promise);
  Object.assign(state, { localMicPublication: { track: { getRTCStatsReport: read } } });
  stats.startPeerLatencyStats();
  await vi.advanceTimersByTimeAsync(9_000);
  expect(read).toHaveBeenCalledTimes(1);
  expect(polls).toHaveLength(0);
  pending.resolve(outbound(100));
  await vi.advanceTimersByTimeAsync(0);
  expect(polls).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(polls).toHaveLength(2);
});

test('a stopped call cannot report late RTT or overwrite the new call outbound baseline', async () => {
  const { stats, state, polls } = await loadPoll();
  const pending = Promise.withResolvers<ReturnType<typeof report>>();
  Object.assign(state, { localMicPublication: { track: { getRTCStatsReport: () => pending.promise } } });
  stats.startPeerLatencyStats();
  stats.stopPeerLatencyStats();
  const read = vi.fn().mockResolvedValueOnce(outbound(100)).mockResolvedValue(outbound(120));
  Object.assign(state, { roomId: 'second', localMicPublication: { track: { getRTCStatsReport: read } } });
  stats.startPeerLatencyStats();
  await vi.advanceTimersByTimeAsync(0);
  expect(polls).toHaveLength(1);
  pending.resolve(outbound(900, 9));
  await vi.advanceTimersByTimeAsync(0);
  expect(polls).toHaveLength(1);
  expect(state.localPingMs).toBeNull(); // the new room starts with an RTT baseline
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.uplink).toEqual({ packets: 20, lost: 0 });
  expect(state.localPingMs).toBe(50);
});

test('sparse RTCP reports only new RTT samples while the UI briefly holds its last ping', async () => {
  const { stats, state, polls } = await loadPoll();
  const rtcp = (timestamp: number, measurements: number) =>
    report([
      { id: 'out', type: 'outbound-rtp', kind: 'audio', packetsSent: measurements * 10 },
      { id: 'pair', type: 'candidate-pair', state: 'succeeded', selected: true, currentRoundTripTime: 0 },
      {
        id: 'rtcp',
        type: 'remote-inbound-rtp',
        kind: 'audio',
        timestamp,
        roundTripTime: 0.1,
        roundTripTimeMeasurements: measurements
      }
    ]);
  const read = vi
    .fn()
    .mockResolvedValueOnce(rtcp(0, 1))
    .mockResolvedValueOnce(rtcp(3000, 2))
    .mockResolvedValueOnce(rtcp(3000, 2))
    .mockResolvedValueOnce(rtcp(9000, 3))
    .mockResolvedValueOnce(rtcp(9000, 3))
    .mockResolvedValueOnce(rtcp(15_000, 4))
    .mockResolvedValue(rtcp(15_000, 4));
  Object.assign(state, { localMicPublication: { track: { getRTCStatsReport: read } } });
  stats.startPeerLatencyStats();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)).toMatchObject({ rttMs: 100 });
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)).toMatchObject({ rttMs: null, rttUnchanged: true });
  expect(state.localPingMs).toBe(100);
  await vi.advanceTimersByTimeAsync(9_000);
  expect(polls.at(-1)).toMatchObject({ rttMs: 100 });
  await vi.advanceTimersByTimeAsync(9_000);
  expect(polls.at(-1)).toMatchObject({ rttMs: null });
  expect(polls.at(-1)).not.toHaveProperty('rttUnchanged');
  expect(state.localPingMs).toBeNull();
});

test('an obsolete rejected stats read cannot clear the new call measured RTT', async () => {
  const { stats, state } = await loadPoll();
  const old = Promise.withResolvers<ReturnType<typeof report>>();
  Object.assign(state, { localMicPublication: { track: { getRTCStatsReport: () => old.promise } } });
  stats.startPeerLatencyStats();
  stats.stopPeerLatencyStats();
  const read = vi.fn().mockResolvedValueOnce(outbound(100)).mockResolvedValue(outbound(120));
  Object.assign(state, { roomId: 'second', localMicPublication: { track: { getRTCStatsReport: read } } });
  stats.startPeerLatencyStats();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(state.localPingMs).toBe(50);

  old.reject(new Error('obsolete sender disappeared'));
  await vi.advanceTimersByTimeAsync(0);
  expect(state.localPingMs).toBe(50);
});

test('an old finally cannot unlock the next call pending poll', async () => {
  const { stats, state, polls } = await loadPoll();
  const old = Promise.withResolvers<ReturnType<typeof report>>();
  const current = Promise.withResolvers<ReturnType<typeof report>>();
  Object.assign(state, { localMicPublication: { track: { getRTCStatsReport: () => old.promise } } });
  stats.startPeerLatencyStats();
  stats.stopPeerLatencyStats();
  const read = vi.fn(() => current.promise);
  Object.assign(state, { localMicPublication: { track: { getRTCStatsReport: read } } });
  stats.startPeerLatencyStats();
  expect(read).toHaveBeenCalledOnce();
  old.resolve(outbound(900));
  await vi.advanceTimersByTimeAsync(9_000);
  expect(read).toHaveBeenCalledOnce();
  expect(polls).toHaveLength(0);
  current.resolve(outbound(100));
  await vi.advanceTimersByTimeAsync(0);
  expect(polls).toHaveLength(1);
});

test.each(['room', 'microphone'])(
  'a replaced %s can start polling before an obsolete request settles',
  async (changed) => {
    const { stats, state, polls } = await loadPoll();
    const old = Promise.withResolvers<ReturnType<typeof report>>();
    const read = vi
      .fn()
      .mockImplementationOnce(() => old.promise)
      .mockResolvedValue(outbound(100));
    Object.assign(state, { localMicPublication: { track: { getRTCStatsReport: read } } });
    stats.startPeerLatencyStats();
    if (changed === 'room') Object.assign(state, { livekitRoom: {} });
    else Object.assign(state, { localMicPublication: { track: { getRTCStatsReport: read } } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(polls).toHaveLength(1);
    old.resolve(outbound(900, 9));
    await vi.advanceTimersByTimeAsync(0);
    expect(polls).toHaveLength(1);
    expect(state.localPingMs).toBeNull(); // a new room or publication starts with an RTT baseline
  }
);

test('a late inbound report cannot seed the next call incoming packet baseline', async () => {
  const { stats, state, polls } = await loadPoll();
  const old = Promise.withResolvers<ReturnType<typeof report>>();
  const oldRead = vi.fn(() => old.promise);
  const peers = (read: () => Promise<ReturnType<typeof report>>) =>
    new Map([
      [
        'peer',
        {
          livekitParticipant: {
            audioTrackPublications: new Map([['mic', { source: 'microphone', track: { getRTCStatsReport: read } }]])
          }
        }
      ]
    ]);
  Object.assign(state, { peers: peers(oldRead) });
  stats.startPeerLatencyStats();
  await vi.advanceTimersByTimeAsync(0);
  expect(oldRead).toHaveBeenCalledOnce();
  stats.stopPeerLatencyStats();
  const read = vi.fn().mockResolvedValueOnce(inbound(100)).mockResolvedValue(inbound(120));
  Object.assign(state, { peers: peers(read) });
  stats.startPeerLatencyStats();
  await vi.advanceTimersByTimeAsync(0);
  old.resolve(inbound(900));
  await vi.advanceTimersByTimeAsync(0);
  expect(polls).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.heard).toEqual([{ peerId: 'peer', packets: 20, lost: 0, concealedSamples: 0, gaps: 0 }]);
});

test('signed RTP loss corrections and bad recovery counters preserve received packets', async () => {
  const { stats, state, polls, noteStrain } = await loadPoll();
  const sample = (
    timestamp: number,
    packetsReceived: number,
    packetsLost: number,
    concealedSamples: number,
    silentConcealedSamples?: number
  ) =>
    report([
      {
        id: 'mic-stats',
        type: 'inbound-rtp',
        kind: 'audio',
        timestamp,
        packetsReceived,
        packetsLost,
        totalSamplesReceived: packetsReceived * 960,
        concealedSamples,
        silentConcealedSamples,
        concealmentEvents: timestamp / 3_000
      }
    ]);
  // By the clock, not by the read: the one-second speech watch reads the same receiver.
  const readings = [
    sample(0, 100, -4, 10_000, 1_000),
    sample(3_000, 140, -2, 10_100, 1_060),
    sample(6_000, 180, 100, 10_200, 1_160),
    sample(9_000, 220, 99, 10_300, 1_200),
    sample(6_000, 180, 100, 10_200, 1_160),
    sample(12_000, 260, 100, 100_000, 1_200),
    sample(15_000, 300, 100, 100_100),
    sample(18_000, 340, 100, 100_200, 1_300),
    sample(21_000, 380, 100, 100_300, 1_340)
  ];
  const startedAt = Date.now();
  const read = async () => readings[Math.min(readings.length - 1, Math.floor((Date.now() - startedAt) / 3_000))];
  const mic = { source: 'microphone', track: { getRTCStatsReport: read } };
  Object.assign(state, {
    peers: new Map([
      [
        'peer',
        {
          livekitParticipant: {
            audioTrackPublications: new Map([
              ['mic', mic],
              ['duplicate', mic]
            ])
          }
        }
      ]
    ])
  });
  stats.startPeerLatencyStats();
  await vi.advanceTimersByTimeAsync(0);
  expect(polls.at(-1)?.heard).toEqual([]);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.heard).toEqual([{ peerId: 'peer', packets: 40, lost: 0, concealedSamples: 40, gaps: 1 }]);
  await vi.advanceTimersByTimeAsync(6_000);
  expect(polls.at(-1)?.heard).toEqual([{ peerId: 'peer', packets: 40, lost: 0, concealedSamples: 60, gaps: 1 }]);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.heard).toEqual([]);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.heard).toEqual([]);
  expect(noteStrain).toHaveBeenLastCalledWith(
    expect.objectContaining({ inboundPackets: 41, inboundLost: 1, playedSamples: 0, concealedSamples: 0 })
  );
  await vi.advanceTimersByTimeAsync(6_000);
  expect(polls.at(-1)?.heard).toEqual([]);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.heard).toEqual([{ peerId: 'peer', packets: 40, lost: 0, concealedSamples: 60, gaps: 1 }]);
});

test('audio rebaselines on mute, track replacement, and an RTP receipt counter reset', async () => {
  const { stats, state, polls } = await loadPoll();
  let received = 100;
  const read = async () => inbound(received);
  const mic = { source: 'microphone', isMuted: false, track: { getRTCStatsReport: read } };
  Object.assign(state, {
    peers: new Map([
      [
        'peer',
        {
          livekitParticipant: { audioTrackPublications: new Map([['mic', mic]]) }
        }
      ]
    ])
  });
  stats.startPeerLatencyStats();
  await vi.advanceTimersByTimeAsync(0);
  received = 110;
  mic.isMuted = true;
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.heard).toEqual([]);
  received = 150;
  mic.isMuted = false;
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.heard).toEqual([]);
  received = 250;
  mic.track = { getRTCStatsReport: read };
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.heard).toEqual([]);
  received = 50;
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.heard).toEqual([]);
  received = 60;
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.heard).toEqual([{ peerId: 'peer', packets: 10, lost: 0, concealedSamples: 0, gaps: 0 }]);
  stats.resetPeerLatencyBaselines();
  received = 300;
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.heard).toEqual([]);
});

test('outbound loss corrections preserve sends and switching the sender rebaselines', async () => {
  const { stats, state, polls } = await loadPoll();
  const up = (packetsSent: number, packetsLost: number) =>
    report([
      { id: 'out', type: 'outbound-rtp', kind: 'audio', packetsSent },
      { id: 'remote', type: 'remote-inbound-rtp', kind: 'audio', packetsLost }
    ]);
  const read = vi
    .fn()
    .mockResolvedValueOnce(up(100, 10))
    .mockResolvedValueOnce(up(150, 9))
    .mockResolvedValueOnce(up(800, 12))
    .mockResolvedValue(up(850, 13));
  const track = { sender: {}, getRTCStatsReport: read };
  Object.assign(state, { localMicPublication: { track } });
  stats.startPeerLatencyStats();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.uplink).toEqual({ packets: 50, lost: 0 });
  track.sender = {};
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.uplink).toEqual({ packets: 0, lost: 0 });
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.uplink).toEqual({ packets: 50, lost: 1 });
});

test('a native round trip between polls rebaselines browser microphones while screen audio stays measured', async () => {
  const { stats, state, polls, noteStrain } = await loadPoll();
  const { setNativeReceiveRouteActive } = await import('@voiceroom/call/engine/core/native-receive-route');
  let received = 100;
  const publication = (source: string) => ({
    source,
    track: { getRTCStatsReport: async () => inbound(received) }
  });
  Object.assign(state, {
    peers: new Map([
      [
        'peer',
        {
          livekitParticipant: {
            audioTrackPublications: new Map([
              ['mic', publication('microphone')],
              ['screen', publication('screen_share_audio')]
            ])
          }
        }
      ]
    ])
  });
  stats.startPeerLatencyStats();
  await vi.advanceTimersByTimeAsync(0);
  setNativeReceiveRouteActive(true);
  setNativeReceiveRouteActive(false);
  received = 150;
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)).toMatchObject({ receiveEngine: 'browser', heard: [] });
  expect(noteStrain).toHaveBeenLastCalledWith(expect.objectContaining({ inboundPackets: 50 }));
  received = 190;
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.heard).toEqual([{ peerId: 'peer', packets: 40, lost: 0, concealedSamples: 0, gaps: 0 }]);
  expect(noteStrain).toHaveBeenLastCalledWith(expect.objectContaining({ inboundPackets: 80 }));
});

test('a late video report cannot seed the next call encoder baseline', async () => {
  const { stats, state, polls, noteStrain } = await loadPoll();
  const old = Promise.withResolvers<ReturnType<typeof report>>();
  const oldRead = vi.fn(() => old.promise);
  Object.assign(state, { localCameraPublication: { track: { getRTCStatsReport: oldRead } } });
  stats.startPeerLatencyStats();
  await vi.advanceTimersByTimeAsync(0);
  expect(oldRead).toHaveBeenCalledOnce();
  stats.stopPeerLatencyStats();
  const read = vi.fn().mockResolvedValueOnce(video(10)).mockResolvedValue(video(12));
  Object.assign(state, { localCameraPublication: { track: { getRTCStatsReport: read } } });
  stats.startPeerLatencyStats();
  await vi.advanceTimersByTimeAsync(0);
  old.resolve(video(900));
  await vi.advanceTimersByTimeAsync(0);
  expect(polls).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(noteStrain).toHaveBeenLastCalledWith(expect.objectContaining({ encodeSeconds: 2 }));
});

test('desktop memory is reported on the first poll, and missing or malformed memory is omitted', async () => {
  const { stats, polls } = await loadPoll();
  const read = vi
    .fn()
    .mockResolvedValueOnce({
      appCpuMs: 1000,
      systemBusyMs: 4000,
      systemTotalMs: 10000,
      memory: {
        total: { count: 8, memoryMb: 1234.5, privateMemoryMb: 700 },
        byType: {
          Browser: { count: 1, memoryMb: 400, privateMemoryMb: 350 },
          GPU: { count: 1, memoryMb: 0 },
          Utility: { memoryMb: Infinity },
          Zygote: { memoryMb: -20 },
          Tab: { memoryMb: '100' },
          'New Process': { memoryMb: 50 }
        }
      }
    })
    .mockResolvedValueOnce({ appCpuMs: 1200, systemBusyMs: 5000, systemTotalMs: 12000 })
    .mockResolvedValueOnce({
      appCpuMs: 1400,
      systemBusyMs: 6000,
      systemTotalMs: 14000,
      memory: { total: { memoryMb: NaN }, byType: { Browser: { memoryMb: 250 } } }
    })
    .mockResolvedValueOnce({
      appCpuMs: NaN,
      memory: { total: { memoryMb: 1920 }, byType: { GPU: { memoryMb: 3000 } } }
    });
  stubWindow({ voiceRoomDesktopLoad: { read } });
  stats.startPeerLatencyStats();

  await vi.advanceTimersByTimeAsync(0);
  expect(polls.at(-1)?.memory).toEqual({ totalMb: 1234.5, byType: { Browser: 400, GPU: 0 } });
  expect(polls.at(-1)?.cpu).toBeUndefined();

  for (const count of [2, 3]) {
    await vi.advanceTimersByTimeAsync(3000);
    expect(polls).toHaveLength(count);
    expect(polls.at(-1)?.memory).toBeUndefined();
    expect(polls.at(-1)?.cpu).toMatchObject({ appPct: 10, systemPct: 50 });
  }
  await vi.advanceTimersByTimeAsync(3000);
  expect(polls.at(-1)?.memory).toEqual({ totalMb: 1920 });
  expect(polls.at(-1)?.cpu).toBeUndefined();
});

test('a late desktop IPC response cannot overwrite the next call CPU baseline', async () => {
  const { stats, polls } = await loadPoll();
  const old = Promise.withResolvers<{ appCpuMs: number; systemBusyMs: number; systemTotalMs: number }>();
  const read = vi
    .fn()
    .mockImplementationOnce(() => old.promise)
    .mockResolvedValueOnce({ appCpuMs: 1000, systemBusyMs: 4000, systemTotalMs: 10000 })
    .mockResolvedValue({ appCpuMs: 1200, systemBusyMs: 5000, systemTotalMs: 12000 });
  stubWindow({ voiceRoomDesktopLoad: { read } });
  stats.startPeerLatencyStats();
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledOnce();
  stats.stopPeerLatencyStats();
  stats.startPeerLatencyStats();
  await vi.advanceTimersByTimeAsync(0);
  old.resolve({ appCpuMs: 900, systemBusyMs: 2000, systemTotalMs: 8000 });
  await vi.advanceTimersByTimeAsync(0);
  expect(polls).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.cpu).toMatchObject({ appPct: 10, systemPct: 50 });
});

test('a rejected stats request releases the poll for the next timer tick', async () => {
  const { stats, state, polls } = await loadPoll();
  const read = vi
    .fn()
    .mockRejectedValueOnce(new Error('stats unavailable'))
    .mockResolvedValueOnce(outbound(100))
    .mockResolvedValue(outbound(120));
  Object.assign(state, { localMicPublication: { track: { getRTCStatsReport: read } } });
  stats.startPeerLatencyStats();
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(polls).toHaveLength(2);
  expect(polls.at(-1)?.rttMs).toBeNull(); // first successful reading establishes the baseline
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.rttMs).toBe(50);
});

test('voice polls expire stale compute pressure', async () => {
  const { stats, polls } = await loadPoll();
  const { noteCpuPressure } = await import('@voiceroom/call/engine/room/call-strain');
  noteCpuPressure('critical');
  stats.startPeerLatencyStats();
  await vi.advanceTimersByTimeAsync(0);
  expect(polls.at(-1)?.cpu?.pressure).toBe('critical');
  await vi.advanceTimersByTimeAsync(9_000);
  expect(polls.at(-1)?.cpu?.pressure).toBe('critical');
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.cpu?.pressure).toBeNull();
});

test('voice polls report browser visibility without suspending polling', async () => {
  const { stats, polls } = await loadPoll();
  stats.startPeerLatencyStats();
  await vi.advanceTimersByTimeAsync(0);
  expect(polls.at(-1)?.windowState).toBe('visible');
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.windowState).toBe('hidden');
});

const playoutReport = (total: number, synthesized: number, events: number) =>
  report([
    {
      id: 'AP',
      type: 'media-playout',
      totalSamplesDuration: total,
      synthesizedSamplesDuration: synthesized,
      synthesizedSamplesEvents: events
    }
  ]);

const playoutParticipant = (read: () => ReturnType<typeof report>) => ({
  livekitParticipant: {
    audioTrackPublications: new Map([
      ['mic', { source: 'microphone', track: { receiver: {}, getRTCStatsReport: async () => read() } }]
    ])
  }
});

test('playout counters shared by receivers are differenced once and unsupported playout is omitted', async () => {
  const { stats, state, polls } = await loadPoll();
  let reading = playoutReport(20, 2, 10);
  const participant = () => playoutParticipant(() => reading);
  const peers = new Map([
    ['a', participant()],
    ['b', participant()]
  ]);
  Object.assign(state, { peers });
  stats.startPeerLatencyStats();
  await vi.advanceTimersByTimeAsync(0);
  expect(polls.at(-1)).not.toHaveProperty('playout');
  peers.set('b', participant());
  reading = playoutReport(22, 2.5, 12);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.playout).toEqual({ totalSeconds: 2, synthesizedSeconds: 0.5, events: 2 });
  reading = inbound(100);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)).not.toHaveProperty('playout');
  reading = playoutReport(1, 0.125, 1);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)).not.toHaveProperty('playout');
  reading = playoutReport(2, 0.125, 1);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.playout).toEqual({ totalSeconds: 1, synthesizedSeconds: 0, events: 0 });
});

test('a replacement receiver starts a new baseline for the same playout report ID', async () => {
  const { stats, state, polls } = await loadPoll();
  let reading = playoutReport(20, 2, 10);
  const peer = playoutParticipant(() => reading);
  Object.assign(state, { peers: new Map([['a', peer]]) });
  stats.startPeerLatencyStats();
  await vi.advanceTimersByTimeAsync(0);
  const replacement = playoutParticipant(() => reading);
  Object.assign(peer.livekitParticipant, replacement.livekitParticipant);
  reading = playoutReport(22, 2, 10);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)).not.toHaveProperty('playout');
  reading = playoutReport(24, 2.5, 11);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.playout).toEqual({ totalSeconds: 2, synthesizedSeconds: 0.5, events: 1 });
});

test('a consecutive playout counter reset starts a new baseline without a missing report', async () => {
  const { stats, state, polls } = await loadPoll();
  let reading = playoutReport(20, 2, 10);
  Object.assign(state, { peers: new Map([['a', playoutParticipant(() => reading)]]) });
  stats.startPeerLatencyStats();
  await vi.advanceTimersByTimeAsync(0);
  reading = playoutReport(1, 0.125, 1);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)).not.toHaveProperty('playout');
  reading = playoutReport(2, 0.125, 1);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.playout).toEqual({ totalSeconds: 1, synthesizedSeconds: 0, events: 0 });
});

test('independent processing relief results are carried by the voice poll', async () => {
  const { stats, polls } = await loadPoll();
  const { noteProcessingRelief, startCaptureDiagnostics, stopCaptureDiagnostics } =
    await import('@voiceroom/call/engine/room/capture-diagnostics');
  startCaptureDiagnostics();
  onTestFinished(stopCaptureDiagnostics);
  const base = { generation: 1, requestedMode: null, actualMode: null, durationMs: 5 };
  noteProcessingRelief({ ...base, kind: 'noise', outcome: 'applied' });
  noteProcessingRelief({ ...base, kind: 'video', outcome: 'failed' });
  noteProcessingRelief({ ...base, kind: 'screen', outcome: 'applied' });
  stats.startPeerLatencyStats();
  await vi.advanceTimersByTimeAsync(0);
  expect(polls.at(-1)?.relief).toMatchObject([
    { kind: 'noise', outcome: 'applied' },
    { kind: 'video', outcome: 'failed' },
    { kind: 'screen', outcome: 'applied' }
  ]);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(polls.at(-1)?.relief).toEqual(polls[0]?.relief);
});
