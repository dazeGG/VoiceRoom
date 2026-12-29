// Packet schedules as data, on the speaker's media timeline: slot n is the
// 20 ms frame starting n * 20 ms into the speech. Seeded, so a run repeats.

export const SLOT_MS = 20;

export type Action = { kind: 'drop'; slot: number } | { kind: 'delay'; slot: number; delayMs: number };

export interface Schedule {
  actions: Action[];
  /** The stretch of media time the scenario impairs, in ms; null for a clean run. */
  span: { fromMs: number; toMs: number } | null;
}

export type Scenario =
  | { kind: 'clean' }
  /** `holes` holes of `missing` frames each, inside three seconds, in speech or in a pause. */
  | { kind: 'holes'; holes: number; missing: number; where: 'speech' | 'pause'; raw?: true }
  | { kind: 'spread'; lossPct: number }
  | { kind: 'gilbert'; lossPct: number; burst: number; seconds?: number }
  | { kind: 'jitter' }
  /** `onset`: the stall begins with a sentence, after a pause; otherwise inside speech. */
  | { kind: 'stall'; ms: number; times: number; onset?: true }
  | { kind: 'outage'; seconds: number };

/** Every damaged stretch begins here: the old policy's five-poll window is full of speech by then. */
export const IMPAIR_FROM_MS = 15_000;
const IMPAIR_MS = 15_000;

export const SCENARIOS: Record<string, Scenario> = {
  clean: { kind: 'clean' },
  'hole-1x300': { kind: 'holes', holes: 1, missing: 15, where: 'speech' },
  'hole-3x100': { kind: 'holes', holes: 3, missing: 5, where: 'speech' },
  'hole-15x20': { kind: 'holes', holes: 15, missing: 1, where: 'speech' },
  'single-15x20-red': { kind: 'holes', holes: 15, missing: 1, where: 'speech', raw: true },
  'pause-1x300': { kind: 'holes', holes: 1, missing: 15, where: 'pause' },
  'pause-3x100': { kind: 'holes', holes: 3, missing: 5, where: 'pause' },
  'pause-15x20': { kind: 'holes', holes: 15, missing: 1, where: 'pause' },
  'spread-3': { kind: 'spread', lossPct: 3 },
  'spread-10': { kind: 'spread', lossPct: 10 },
  'spread-20': { kind: 'spread', lossPct: 20 },
  'spread-30': { kind: 'spread', lossPct: 30 },
  'burst-10-short': { kind: 'gilbert', lossPct: 10, burst: 2 },
  'burst-10-long': { kind: 'gilbert', lossPct: 10, burst: 8 },
  'burst-20-short': { kind: 'gilbert', lossPct: 20, burst: 2 },
  'burst-20-long': { kind: 'gilbert', lossPct: 20, burst: 8 },
  'jitter-spikes': { kind: 'jitter' },
  'stall-200': { kind: 'stall', ms: 200, times: 1 },
  'stall-500': { kind: 'stall', ms: 500, times: 1 },
  'stall-500x4': { kind: 'stall', ms: 500, times: 4 },
  'stall-500-onset': { kind: 'stall', ms: 500, times: 1, onset: true },
  'outage-1s': { kind: 'outage', seconds: 1 },
  'outage-3s': { kind: 'outage', seconds: 3 },
  'outage-8s': { kind: 'outage', seconds: 8 },
  'bad-10s-then-clean': { kind: 'gilbert', lossPct: 30, burst: 5, seconds: 10 },
  // Held out: the speech watch's limits were chosen on the patterns above, never on these.
  'held-hole-1x160': { kind: 'holes', holes: 1, missing: 8, where: 'speech' },
  'held-hole-2x200': { kind: 'holes', holes: 2, missing: 10, where: 'speech' },
  'held-hole-1x500': { kind: 'holes', holes: 1, missing: 25, where: 'speech' },
  'held-hole-6x60': { kind: 'holes', holes: 6, missing: 3, where: 'speech' },
  'held-pause-2x200': { kind: 'holes', holes: 2, missing: 10, where: 'pause' },
  'held-spread-25': { kind: 'spread', lossPct: 25 },
  'held-burst-15': { kind: 'gilbert', lossPct: 15, burst: 4 },
  'held-stall-350': { kind: 'stall', ms: 350, times: 1 },
  'held-outage-2s': { kind: 'outage', seconds: 2 },
  'held-outage-5s': { kind: 'outage', seconds: 5 }
};

/** mulberry32: small, seeded, good enough to place packets. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every slot of [from, from + length) is speech (or every slot silent). */
function uniform(speech: readonly boolean[], from: number, length: number, want: boolean): boolean {
  if (from < 0 || from + length > speech.length) return false;
  for (let i = from; i < from + length; i++) if (speech[i] !== want) return false;
  return true;
}

/**
 * The starts of `count` runs of `length` slots, all in speech or all in
 * pauses, apart from each other. In speech they fall inside three seconds; a
 * pause is shorter than that, so pause holes take the first pauses that fit.
 */
function placeHoles(
  speech: readonly boolean[],
  count: number,
  length: number,
  where: 'speech' | 'pause',
  random: () => number
): number[] {
  const first = IMPAIR_FROM_MS / SLOT_MS;
  const want = where === 'speech';
  const clear = 3;
  const span = 3000 / SLOT_MS;
  const fits = (starts: number[], slot: number) =>
    starts.every((other) => Math.abs(other - slot) >= length + clear) && uniform(speech, slot, length, want);
  for (let from = first; from < speech.length - span; from += 5) {
    const end = where === 'speech' ? from + span : speech.length - length;
    for (let attempt = 0; attempt < 50; attempt++) {
      const starts: number[] = [];
      for (let hole = 0; hole < count; hole++) {
        const low = where === 'speech' ? from + Math.floor((hole * span) / count) : from;
        const high = where === 'speech' ? from + Math.floor(((hole + 1) * span) / count) : end;
        const candidates: number[] = [];
        for (let slot = low; slot < Math.max(high, low + 1); slot++) if (fits(starts, slot)) candidates.push(slot);
        const pick =
          where === 'speech'
            ? candidates[Math.floor(random() * candidates.length)]
            : candidates[Math.floor(random() * Math.min(candidates.length, 10))];
        if (pick === undefined) break;
        starts.push(pick);
      }
      if (starts.length === count) return starts.sort((a, b) => a - b);
    }
  }
  throw new Error(`the speech has no room for ${count} holes of ${length} slots in ${where}`);
}

const stretch = (first: number | undefined, last: number | undefined): Schedule['span'] =>
  first === undefined || last === undefined ? null : { fromMs: first * SLOT_MS, toMs: (last + 1) * SLOT_MS };

const drops = (slots: number[]): Schedule => ({
  actions: slots.map((slot) => ({ kind: 'drop', slot })),
  span: stretch(slots[0], slots.at(-1))
});

const range = (from: number, length: number) => Array.from({ length }, (_, i) => from + i);

/**
 * The first slot at or after `from` inside speech (200 ms of it on both sides),
 * or where speech starts after half a second of pause. The two differ: with DTX
 * the receiver is playing comfort noise before an onset.
 */
function speechFrom(speech: readonly boolean[], from: number, onset = false): number {
  for (let slot = from; slot < speech.length; slot++)
    if (uniform(speech, slot, 10, true) && uniform(speech, slot - (onset ? 25 : 10), onset ? 25 : 10, !onset))
      return slot;
  throw new Error(`the speech has no ${onset ? 'onset' : 'stretch'} after slot ${from}`);
}

export function buildSchedule(scenario: Scenario, speech: readonly boolean[], seed: number): Schedule {
  const random = seeded(seed * 7919 + 13);
  const first = IMPAIR_FROM_MS / SLOT_MS;
  switch (scenario.kind) {
    case 'clean':
      return { actions: [], span: null };
    case 'holes': {
      // RED carries each frame again in the next packet, so one packet more than
      // the frames to lose; `raw` drops single packets to show RED hiding them.
      const packets = scenario.raw ? scenario.missing : scenario.missing + 1;
      const starts = placeHoles(speech, scenario.holes, packets, scenario.where, random);
      return drops(starts.flatMap((start) => range(start, packets)));
    }
    case 'spread': {
      const step = 100 / scenario.lossPct;
      const slots: number[] = [];
      for (let at = first + random() * step; at < first + IMPAIR_MS / SLOT_MS; at += step)
        slots.push(Math.floor(at + (random() - 0.5) * Math.min(2, step / 4)));
      return drops([...new Set(slots)].sort((a, b) => a - b));
    }
    case 'gilbert': {
      // Lost state is left with 1 / burst, entered so the mean loss is lossPct.
      const leave = 1 / scenario.burst;
      const enter = (leave * scenario.lossPct) / (100 - scenario.lossPct);
      const length = ((scenario.seconds ?? IMPAIR_MS / 1000) * 1000) / SLOT_MS;
      const target = Math.round((length * scenario.lossPct) / 100);
      // A short stretch of a bursty chain strays far from its mean, and runs at
      // equal mean loss must really be equal: take the first draw that is.
      let slots: number[] = [];
      for (let attempt = 0; attempt < 1000; attempt++) {
        slots = [];
        let lost = random() < scenario.lossPct / 100;
        for (let slot = first; slot < first + length; slot++) {
          if (lost) slots.push(slot);
          lost = lost ? random() >= leave : random() < enter;
        }
        if (Math.abs(slots.length - target) <= Math.max(1, target * 0.05)) break;
      }
      return drops(slots);
    }
    case 'jitter': {
      // A queue every second and a half: five packets arrive 150 to 500 ms late.
      const actions: Action[] = [];
      for (let slot = first; slot < first + IMPAIR_MS / SLOT_MS; slot += 75) {
        const start = slot + Math.floor(random() * 25);
        const delayMs = 150 + Math.floor(random() * 350);
        for (const delayed of range(start, 5)) actions.push({ kind: 'delay', slot: delayed, delayMs });
      }
      return { actions, span: { fromMs: IMPAIR_FROM_MS, toMs: IMPAIR_FROM_MS + IMPAIR_MS } };
    }
    case 'stall': {
      const length = scenario.ms / SLOT_MS;
      const actions: Action[] = [];
      let last = 0;
      for (let time = 0; time < scenario.times; time++) {
        const start = speechFrom(speech, first + time * 175 + Math.floor(random() * 50), scenario.onset);
        // Everything held until the stall ends, then released at once.
        for (let i = 0; i < length; i++)
          actions.push({ kind: 'delay', slot: start + i, delayMs: scenario.ms - i * SLOT_MS });
        last = start + length;
      }
      return { actions, span: stretch(actions[0]?.slot, last - 1) };
    }
    case 'outage': {
      const start = speechFrom(speech, first + Math.floor(random() * 100));
      return drops(range(start, (scenario.seconds * 1000) / SLOT_MS));
    }
  }
}

/**
 * The speech frames no packet brings: RED (one redundant frame) returns a
 * dropped frame when the next packet arrives. Opus in-band FEC and late
 * arrivals are left to the recording to show.
 */
export function lostSpeechFrames(schedule: Schedule, speech: readonly boolean[], red = true): number[] {
  const dropped = new Set(schedule.actions.filter((a) => a.kind === 'drop').map((a) => a.slot));
  return [...dropped].filter((slot) => speech[slot] && (!red || dropped.has(slot + 1))).sort((a, b) => a - b);
}
