// Turns captured runs into ground truth, policy results and the readable summary.

import { alignSpeech, mergeDamage, type Features, type Damage } from './align.mts';
import { policyMetrics, rangeOf, type PolicyMetrics, type Poll, type Range } from './metrics.mts';
import { lostSpeechFrames, SLOT_MS, type Schedule } from './schedule.mts';
import { replayPolls, replayWatch, type PollState, type Sample } from './tracker.mts';
import type { PacketLog } from './relay.mts';

export const PHASES_MS = [0, 500, 1000, 1500, 2000, 2500];
/** The watch reads every second, so its phases lie within one. */
const WATCH_PHASES_MS = [0, 170, 330, 500, 670, 830];
/** The first seconds are the jitter buffer settling, before any scenario begins. */
const SETTLE_MS = 5000;
/** NetEQ keeps stretching and squeezing for a while after an impairment ends. */
const RECOVERY_MS = 5000;

/**
 * Only what a schedule can have caused: nothing before its stretch, nor long
 * after it. A clean run keeps everything past the start, so it shows what the
 * detector finds where nothing was done.
 */
export function attributable(damage: readonly Damage[], span: Schedule['span']): Damage[] {
  const from = span ? span.fromMs - 200 : SETTLE_MS;
  const to = span ? span.toMs + RECOVERY_MS : Infinity;
  return damage.filter((d) => d.sourceMs >= from && d.sourceMs <= to);
}

export interface RunInput {
  scenario: string;
  seed: number;
  schedule: Schedule;
  samples: Sample[];
  packets: PacketLog[];
}

export interface PolicyRun extends PolicyMetrics {
  phaseMs: number;
}

export interface RunResult {
  scenario: string;
  seed: number;
  scheduled: { droppedPackets: number; delayedPackets: number; lostFrames: number; longestLostMs: number };
  measured: {
    holes: number;
    totalMs: number;
    longestMs: number;
    missingMs: number;
    alteredMs: number;
    breakMs: number;
    /** What WebRTC itself counted as made up outside silence. */
    concealedMs: number;
    delayMs: { median: number; min: number; max: number };
  };
  damage: Damage[];
  old: PolicyRun[];
  /** The old policy's warnings about dropouts: those for delay alone left out. */
  dropouts: PolicyRun[];
  /** The old policy's red. */
  red: PolicyRun[];
  shadow: PolicyRun[];
  /** The one-second speech watch: any warning, and its red (a word lost or the voice gone). */
  watch: PolicyRun[];
  watchRed: PolicyRun[];
  /** Phases whose old warning fell on the listener itself and on the speaker. */
  blamed: { listener: number; speaker: number; speakerUplink: { listener: number; speaker: number } };
  uplink: PolicyRun[];
  polls: PollState[];
}

const longestRun = (slots: number[]) => {
  let longest = 0;
  let run = 0;
  for (let i = 0; i < slots.length; i++) {
    run = slots[i] === (slots[i - 1] ?? -2) + 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
  }
  return longest;
};

export function analyzeRun(
  input: RunInput,
  source: Features,
  heard: Features,
  speech: readonly boolean[],
  thresholdDb: number,
  waveform: { source: Int16Array; recording: Int16Array; clean: Float32Array }
): RunResult {
  const aligned = alignSpeech(source, heard, { thresholdDb, waveform });
  const damage = attributable(aligned.damage, input.schedule.span);
  const merged = mergeDamage(damage);
  const total = (list: { fromMs: number; toMs: number }[]) => list.reduce((sum, d) => sum + d.toMs - d.fromMs, 0);
  const lost = lostSpeechFrames(input.schedule, speech);
  const concealed = (() => {
    const at = (atMs: number) =>
      input.samples.findLast((s) => s.atMs <= atMs)?.listener.find((stat) => stat.type === 'inbound-rtp');
    const number = (value: unknown) => (typeof value === 'number' ? value : 0);
    const spoken = (stat: Record<string, unknown> | undefined) =>
      number(stat?.concealedSamples) - number(stat?.silentConcealedSamples);
    return Math.round((spoken(at(source.frames * 10)) - spoken(at(0))) / 48);
  })();
  const perPhase = (uplinkAsSeen: boolean) =>
    PHASES_MS.map((phaseMs) => ({ phaseMs, polls: replayPolls(input.samples, phaseMs, uplinkAsSeen) }));
  const clean = perPhase(false);
  const lossy = perPhase(true);
  const level = (word: string) => word !== 'none' && !word.startsWith('good');
  const measure = (runs: { phaseMs: number; polls: PollState[] }[], warns: (poll: PollState) => boolean): PolicyRun[] =>
    runs.map(({ phaseMs, polls }) => ({
      phaseMs,
      ...policyMetrics(
        polls.map((poll): Poll => ({ atMs: poll.atMs, warning: warns(poll) })),
        merged
      )
    }));
  const ticks = WATCH_PHASES_MS.map((phaseMs) => ({ phaseMs, ticks: replayWatch(input.samples, phaseMs) }));
  const watch = (warns: (state: string) => boolean): PolicyRun[] =>
    ticks.map(({ phaseMs, ticks }) => ({
      phaseMs,
      ...policyMetrics(
        ticks.map(({ atMs, state }): Poll => ({ atMs, warning: atMs > SETTLE_MS && state !== null && warns(state) })),
        merged
      )
    }));
  const blame = (runs: { polls: PollState[] }[]) => ({
    listener: runs.filter((run) => run.polls.some((poll) => level(poll.listener))).length,
    speaker: runs.filter((run) => run.polls.some((poll) => level(poll.speaker))).length
  });
  return {
    scenario: input.scenario,
    seed: input.seed,
    scheduled: {
      droppedPackets: input.packets.filter((p) => p.action === 'drop').length,
      delayedPackets: input.packets.filter((p) => p.action === 'delay').length,
      lostFrames: lost.length,
      longestLostMs: longestRun(lost) * SLOT_MS
    },
    measured: {
      holes: merged.length,
      totalMs: total(merged),
      longestMs: merged.reduce((max, d) => Math.max(max, d.toMs - d.fromMs), 0),
      missingMs: total(damage.filter((d) => d.kind === 'missing')),
      alteredMs: total(damage.filter((d) => d.kind === 'altered')),
      breakMs: total(damage.filter((d) => d.kind === 'break')),
      concealedMs: concealed,
      delayMs: aligned.delayMs
    },
    damage,
    old: measure(clean, (poll) => poll.warning),
    dropouts: measure(clean, (poll) =>
      [poll.listener, poll.speaker].some((word) => level(word) && !word.endsWith(':delay'))
    ),
    red: measure(clean, (poll) => [poll.listener, poll.speaker].some((word) => word.startsWith('bad'))),
    shadow: measure(clean, (poll) => poll.shadow),
    watch: watch((state) => state !== 'good'),
    watchRed: watch((state) => state === 'bad' || state === 'vanished'),
    uplink: measure(lossy, (poll) => poll.warning),
    blamed: { ...blame(clean), speakerUplink: blame(lossy) },
    polls: clean[0]?.polls ?? []
  };
}

const text = (range: Range | null, unit = 1000) => {
  if (!range) return '—';
  const show = (v: number) => (unit === 1 ? String(v) : (v / unit).toFixed(1));
  return range.min === range.max ? show(range.median) : `${show(range.min)}–${show(range.max)} (${show(range.median)})`;
};

export function summarizeScenario(runs: readonly RunResult[]) {
  const scenario = runs[0]?.scenario ?? '';
  const pick = (get: (run: RunResult) => number) => rangeOf(runs.map(get));
  const policy = (get: (run: RunResult) => PolicyRun[]) => {
    const all = runs.flatMap(get);
    const damaged = all.filter((r) => r.stretches > 0);
    return {
      phases: all.length,
      damaged: damaged.length,
      warned: damaged.filter((r) => r.warnDelayMs !== null).length,
      warnDelayMs: rangeOf(damaged.map((r) => r.warnDelayMs)),
      clearDelayMs: rangeOf(damaged.map((r) => r.clearDelayMs)),
      missed: rangeOf(damaged.map((r) => r.missed)),
      stretches: rangeOf(damaged.map((r) => r.stretches)),
      cleanWarnings: rangeOf(all.map((r) => r.cleanWarnings)),
      staleWarnings: rangeOf(all.map((r) => r.staleWarnings))
    };
  };
  return {
    scenario,
    scheduledLostMs: pick((r) => r.scheduled.lostFrames * SLOT_MS),
    holes: pick((r) => r.measured.holes),
    totalMs: pick((r) => r.measured.totalMs),
    longestMs: pick((r) => r.measured.longestMs),
    missingMs: pick((r) => r.measured.missingMs),
    alteredMs: pick((r) => r.measured.alteredMs),
    breakMs: pick((r) => r.measured.breakMs),
    concealedMs: pick((r) => r.measured.concealedMs),
    old: policy((r) => r.old),
    dropouts: policy((r) => r.dropouts),
    red: policy((r) => r.red),
    shadow: policy((r) => r.shadow),
    watch: policy((r) => r.watch),
    watchRed: policy((r) => r.watchRed),
    uplink: policy((r) => r.uplink),
    blamed: {
      listener: runs.reduce((n, r) => n + r.blamed.listener, 0),
      speaker: runs.reduce((n, r) => n + r.blamed.speaker, 0),
      uplinkListener: runs.reduce((n, r) => n + r.blamed.speakerUplink.listener, 0),
      uplinkSpeaker: runs.reduce((n, r) => n + r.blamed.speakerUplink.speaker, 0)
    }
  };
}

export function markdown(
  scenarios: ReturnType<typeof summarizeScenario>[],
  meta: Record<string, string | number>
): string {
  const lines = ['# Voice replay bench', '', ...Object.entries(meta).map(([k, v]) => `- ${k}: ${v}`), ''];
  lines.push(
    '## Real damage (measured in the recording, ranges over seeds, ms unless named)',
    '',
    '| scenario | scheduled lost (RED counted) | holes | total | longest | gone | altered | breaks | WebRTC concealed |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |'
  );
  for (const s of scenarios)
    lines.push(
      `| ${s.scenario} | ${[
        s.scheduledLostMs,
        s.holes,
        s.totalMs,
        s.longestMs,
        s.missingMs,
        s.alteredMs,
        s.breakMs,
        s.concealedMs
      ]
        .map((r) => text(r, 1))
        .join(' | ')} |`
    );
  for (const [key, title] of [
    ['old', 'Old policy (either verdict not good)'],
    ['dropouts', 'Old policy without warnings for delay alone'],
    ['red', 'Old policy, red (bad) only'],
    ['shadow', 'Shadow policy (speech candidate in the poll)'],
    ['watch', 'Speech watch, any warning (counts are seconds, not polls)'],
    ['watchRed', 'Speech watch, red only (counts are seconds, not polls)'],
    ['uplink', 'Old policy, the speaker reporting the loss as its uplink']
  ] as const) {
    lines.push(
      '',
      `## ${title}`,
      '',
      'Over seeds and poll phases; delays in seconds, min–max (median).',
      '',
      '| scenario | warned / damaged runs | delay to warn | delay to clear | missed stretches / all | warnings on clean poll | warnings 15 s after clean |',
      '| --- | --- | --- | --- | --- | --- | --- |'
    );
    for (const s of scenarios) {
      const p = s[key];
      lines.push(
        `| ${s.scenario} | ${p.warned}/${p.damaged} | ${text(p.warnDelayMs)} | ${text(p.clearDelayMs)} | ${text(p.missed, 1)} / ${text(p.stretches, 1)} | ${text(p.cleanWarnings, 1)} | ${text(p.staleWarnings, 1)} |`
      );
    }
  }
  lines.push(
    '',
    '## Who the old policy blamed (runs × phases with any warning on that peer)',
    '',
    '| scenario | listener | speaker | listener, uplink reported | speaker, uplink reported |',
    '| --- | --- | --- | --- | --- |'
  );
  for (const s of scenarios)
    lines.push(
      `| ${s.scenario} | ${s.blamed.listener} | ${s.blamed.speaker} | ${s.blamed.uplinkListener} | ${s.blamed.uplinkSpeaker} |`
    );
  return lines.join('\n') + '\n';
}

/** One row a second: damaged ms, and each policy's state at the latest poll (first phase). */
export function timeline(run: RunResult, seconds: number): string {
  const lines = [
    `### ${run.scenario} (seed ${run.seed})`,
    '',
    '| s | damaged ms | listener | speaker | shadow | poll packets / lost / concealed ms |',
    '| --- | --- | --- | --- | --- | --- |'
  ];
  for (let second = 0; second < seconds; second++) {
    const from = second * 1000;
    const damaged = mergeDamage(run.damage).reduce(
      (sum, d) => sum + Math.max(0, Math.min(d.toMs, from + 1000) - Math.max(d.fromMs, from)),
      0
    );
    const poll = run.polls.filter((p) => p.atMs < from + 1000).at(-1);
    const fresh = poll && poll.atMs >= from;
    lines.push(
      `| ${second} | ${damaged || ''} | ${poll?.listener ?? ''} | ${poll?.speaker ?? ''} | ${poll?.shadow ? 'speech' : poll?.shadowMeasured ? 'good' : 'unknown'} | ${fresh ? `${poll.packets} / ${poll.lost} / ${poll.concealedMs}` : ''} |`
    );
  }
  return lines.join('\n') + '\n';
}
