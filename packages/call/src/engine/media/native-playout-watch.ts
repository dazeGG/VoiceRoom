import type { NativeVoiceStats } from '../desktop-capabilities';
import { counterGrowth } from './rtc-stats';

const STALL_MS = 4_000;
// The helper polls once per second. Allow its fourth sample to arrive on the boundary.
const STATS_TIMEOUT_MS = STALL_MS + 1;
const ACTIVE_PACKETS_PER_SECOND = 12;

/** Watch a selected, audible native stream while its control connection is still alive. */
export class ExclusivePlayoutWatch {
  private expected = false;
  private speaking = false;
  private tracks = 1;
  private previous: { sample: NativeVoiceStats; time: number } | undefined;
  private stalledSince: number | undefined;
  private deadline?: ReturnType<typeof setTimeout>;

  constructor(private readonly fallback: () => void) {}

  expect(audible: boolean, speaking = false, tracks = 1): void {
    if (!audible) {
      this.stop();
      return;
    }
    this.speaking = speaking;
    this.tracks = Math.max(1, tracks);
    if (this.expected) return;
    this.expected = true;
    this.waitForStats();
  }

  observe(sample: NativeVoiceStats): void {
    if (!this.expected) return;
    this.waitForStats();
    const time = performance.now();
    const before = this.previous;
    this.previous = { sample, time };
    if (!before) return;

    const deltaMs = time - before.time;
    if (deltaMs <= 0) return;
    const decoded =
      counterGrowth(
        sample.totalSamplesReceived || sample.jitterBufferEmittedCount,
        before.sample.totalSamplesReceived || before.sample.jitterBufferEmittedCount
      ) - counterGrowth(sample.concealedSamples, before.sample.concealedSamples);
    const packets = counterGrowth(sample.packetsReceived ?? 0, before.sample.packetsReceived ?? 0);
    // A silent Opus sender still sends sparse DTX packets. In groups these
    // counts add up. SFU speaking state is independent of the local decoder.
    const activeRtp = packets * 1000 >= deltaMs * ACTIVE_PACKETS_PER_SECOND * this.tracks;
    if (decoded > 0 || (!this.speaking && !activeRtp)) {
      this.stalledSince = undefined;
      return;
    }
    this.stalledSince ??= before.time;
    if (time - this.stalledSince >= STALL_MS) this.expire();
  }

  stop(): void {
    clearTimeout(this.deadline);
    this.expected = false;
    this.previous = undefined;
    this.stalledSince = undefined;
  }

  private waitForStats(): void {
    clearTimeout(this.deadline);
    this.deadline = setTimeout(() => this.expire(), STATS_TIMEOUT_MS);
  }

  private expire(): void {
    if (!this.expected) return;
    this.stop();
    this.fallback();
  }
}
