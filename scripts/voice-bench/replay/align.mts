// Where the speech was missing or interrupted in what the listener played.
// Source and recording share one audio clock, so only the playout delay is
// unknown, and it moves: the jitter buffer stretches, squeezes and jumps. A
// Viterbi path over that delay follows it; what the path cannot match is
// missing speech, and a step up of the delay inside speech is a break in it.
// Resolution is one 10 ms frame and the window is 32 ms, so treat every edge
// as uncertain by about 30 ms.

import { SAMPLE_RATE } from './wav.mts';

export const HOP_MS = 10;
const HOP = (SAMPLE_RATE * HOP_MS) / 1000;
const FFT = 2048;
const WINDOW = 1536;
const BANDS = 24;
/** Energies this far under full scale count as silence, whatever their shape. */
const FLOOR_DB = -65;
/** Source frames this loud carry speech. */
const SPEECH_DB = -45;
const CLIP_DB = 25;

export interface Features {
  bands: Float32Array;
  level: Float32Array;
  frames: number;
}

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j] ?? 0, re[i] ?? 0];
      [im[i], im[j]] = [im[j] ?? 0, im[i] ?? 0];
    }
  }
  for (let length = 2; length <= n; length <<= 1) {
    const angle = (-2 * Math.PI) / length;
    const stepRe = Math.cos(angle);
    const stepIm = Math.sin(angle);
    for (let i = 0; i < n; i += length) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < length / 2; k++) {
        const a = i + k;
        const b = a + length / 2;
        const bRe = (re[b] ?? 0) * wRe - (im[b] ?? 0) * wIm;
        const bIm = (re[b] ?? 0) * wIm + (im[b] ?? 0) * wRe;
        re[b] = (re[a] ?? 0) - bRe;
        im[b] = (im[a] ?? 0) - bIm;
        re[a] = (re[a] ?? 0) + bRe;
        im[a] = (im[a] ?? 0) + bIm;
        const next = wRe * stepRe - wIm * stepIm;
        wIm = wRe * stepIm + wIm * stepRe;
        wRe = next;
      }
    }
  }
}

/** Log mel band energies every 10 ms; frame n is centred on n * 10 ms. */
export function features(samples: Int16Array): Features {
  const frames = Math.floor(samples.length / HOP);
  const bands = new Float32Array(frames * BANDS);
  const level = new Float32Array(frames);
  const mel = (hz: number) => 2595 * Math.log10(1 + hz / 700);
  const hzOf = (m: number) => 700 * (10 ** (m / 2595) - 1);
  const edges = Array.from({ length: BANDS + 2 }, (_, i) =>
    Math.round((hzOf(mel(100) + ((mel(8000) - mel(100)) * i) / (BANDS + 1)) * FFT) / SAMPLE_RATE)
  );
  const hann = Float64Array.from({ length: WINDOW }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WINDOW));
  const re = new Float64Array(FFT);
  const im = new Float64Array(FFT);
  for (let frame = 0; frame < frames; frame++) {
    re.fill(0);
    im.fill(0);
    let energy = 0;
    for (let i = 0; i < WINDOW; i++) {
      const value = (samples[frame * HOP - WINDOW / 2 + i] ?? 0) / 32768;
      re[i] = value * (hann[i] ?? 0);
      energy += value * value;
    }
    level[frame] = 10 * Math.log10(energy / WINDOW + 1e-12);
    fft(re, im);
    for (let band = 0; band < BANDS; band++) {
      const low = edges[band] ?? 0;
      const mid = edges[band + 1] ?? 0;
      const high = edges[band + 2] ?? 0;
      let sum = 0;
      for (let bin = low; bin <= high; bin++) {
        const weight = bin < mid ? (bin - low) / (mid - low || 1) : (high - bin) / (high - mid || 1);
        sum += weight * ((re[bin] ?? 0) * (re[bin] ?? 0) + (im[bin] ?? 0) * (im[bin] ?? 0));
      }
      bands[frame * BANDS + band] = Math.max(FLOOR_DB, 10 * Math.log10((sum * 4) / (WINDOW * WINDOW) + 1e-12));
    }
  }
  return { bands, level, frames };
}

function distance(source: Features, t: number, heard: Features, u: number): number {
  let sum = 0;
  for (let band = 0; band < BANDS; band++) {
    const a = source.bands[t * BANDS + band] ?? 0;
    const b = u >= 0 && u < heard.frames ? (heard.bands[u * BANDS + band] ?? 0) : FLOOR_DB;
    sum += Math.min(CLIP_DB, Math.abs(a - b));
  }
  return sum / BANDS;
}

/** The playout delay of each source frame, in frames: cheapest path with a bounded price for a jump. */
function delayPath(source: Features, heard: Features, maxDelay: number): Int32Array {
  const states = maxDelay + 1;
  const STEP = 1.5;
  const JUMP = 80;
  // A frame nothing matches costs the same everywhere, so missing speech does
  // not send the path off to some other sound that happens to be nearer.
  const UNMATCHED = 5;
  let cost = new Float64Array(states);
  let next = new Float64Array(states);
  const back = new Int16Array(source.frames * states);
  for (let t = 0; t < source.frames; t++) {
    let best = 0;
    for (let d = 1; d < states; d++) if ((cost[d] ?? 0) < (cost[best] ?? 0)) best = d;
    const from = new Int16Array(states);
    for (let d = 0; d < states; d++) {
      next[d] = cost[d] ?? 0;
      from[d] = d;
    }
    for (let d = 1; d < states; d++)
      if ((next[d - 1] ?? 0) + STEP < (next[d] ?? 0)) {
        next[d] = (next[d - 1] ?? 0) + STEP;
        from[d] = from[d - 1] ?? 0;
      }
    for (let d = states - 2; d >= 0; d--)
      if ((next[d + 1] ?? 0) + STEP < (next[d] ?? 0)) {
        next[d] = (next[d + 1] ?? 0) + STEP;
        from[d] = from[d + 1] ?? 0;
      }
    for (let d = 0; d < states; d++) {
      if ((cost[best] ?? 0) + JUMP < (next[d] ?? 0)) {
        next[d] = (cost[best] ?? 0) + JUMP;
        from[d] = best;
      }
      // A hair of preference for short delays settles stretches of pure silence at the start.
      next[d] = (next[d] ?? 0) + Math.min(UNMATCHED, distance(source, t, heard, t + d)) + d * 1e-6;
      back[t * states + d] = from[d] ?? 0;
    }
    [cost, next] = [next, cost];
  }
  const path = new Int32Array(source.frames);
  let d = 0;
  for (let k = 1; k < states; k++) if ((cost[k] ?? 0) < (cost[d] ?? 0)) d = k;
  for (let t = source.frames - 1; t >= 0; t--) {
    path[t] = d;
    d = back[t * states + d] ?? 0;
  }
  return path;
}

/**
 * How well each 10 ms of source speech survives as a waveform: the best
 * normalised correlation near the delay path, -1 where the source is quiet. A
 * spectral comparison cannot see a concealed 20 ms frame, the concealment
 * imitates it too well; the waveform can.
 */
export function waveformMatch(source: Int16Array, recording: Int16Array, path: Int32Array): Float32Array {
  const match = new Float32Array(path.length).fill(-1);
  const scale = 1 / 32768;
  const near = SAMPLE_RATE / 200;
  const wide = SAMPLE_RATE / 40;
  let lag: number | undefined;
  for (let frame = 1; frame < path.length; frame++) {
    const from = frame * HOP;
    let energy = 0;
    for (let i = 0; i < HOP; i++) energy += ((source[from + i] ?? 0) * scale) ** 2;
    if (10 * Math.log10(energy / HOP + 1e-12) <= SPEECH_DB) continue;
    const search = (centre: number, reach: number) => {
      let best = -1;
      let at = centre;
      for (let l = centre - reach; l <= centre + reach; l++) {
        let product = 0;
        let power = 0;
        for (let i = 0; i < HOP; i++) {
          const heard = (recording[from + i + l] ?? 0) * scale;
          product += heard * (source[from + i] ?? 0) * scale;
          power += heard * heard;
        }
        const value = product / Math.sqrt(energy * power + 1e-12);
        if (value > best) {
          best = value;
          at = l;
        }
      }
      return { best, at };
    };
    let found = search(lag ?? (path[frame] ?? 0) * HOP, near);
    if (found.best < 0.9) {
      // The playout may have been stretched or squeezed: look further, and
      // move only for a match no concealment reaches.
      const again = search((path[frame] ?? 0) * HOP, wide);
      if (again.best >= 0.9 || (lag === undefined && again.best > found.best)) found = again;
    }
    if (found.best >= 0.9) lag = found.at;
    match[frame] = found.best;
  }
  return match;
}

export interface Damage {
  /** `missing`: the sound is gone; `altered`: something else was played in its place. */
  kind: 'missing' | 'altered' | 'break';
  /** In the listener's time: when it was played, from the start of the speech. */
  fromMs: number;
  toMs: number;
  /** Where in the source it belongs. */
  sourceMs: number;
}

export interface Alignment {
  damage: Damage[];
  /** Per source speech frame, how far the recording is from it, in dB. */
  distances: number[];
  path: Int32Array;
  delayMs: { median: number; min: number; max: number };
}

/**
 * `thresholdDb`: a speech frame further than this from every nearby recorded
 * frame is missing. Calibrate it on a clean run (see the report).
 */
export function alignSpeech(
  source: Features,
  heard: Features,
  {
    thresholdDb = 8,
    maxDelayMs = 4000,
    waveform
  }: {
    thresholdDb?: number;
    maxDelayMs?: number;
    /** Waveforms, and the match each frame reached in clean runs of the same speech. */
    waveform?: { source: Int16Array; recording: Int16Array; clean: Float32Array };
  } = {}
): Alignment {
  const path = delayPath(source, heard, maxDelayMs / HOP_MS);
  const speech = (t: number) => (source.level[t] ?? -120) > SPEECH_DB;
  const distances: number[] = [];
  const missing = new Uint8Array(source.frames);
  const off = Array.from({ length: source.frames }, (_, t) => {
    let best = Infinity;
    for (let slack = -2; slack <= 2; slack++)
      best = Math.min(best, distance(source, t, heard, t + (path[t] ?? 0) + slack));
    return best;
  });
  for (let t = 0; t < source.frames; t++) {
    if (!speech(t)) continue;
    // Three-frame median: one odd frame is not a hole.
    const value = [off[t - 1] ?? off[t] ?? 0, off[t] ?? 0, off[t + 1] ?? off[t] ?? 0].sort((a, b) => a - b)[1] ?? 0;
    distances.push(value);
    if (value > thresholdDb) missing[t] = 1;
  }
  const damage: Damage[] = [];
  for (let t = 0; t < source.frames; t++) {
    if (!missing[t]) continue;
    let end = t + 1;
    // Holes closer than three frames are one.
    while (missing[end] || missing[end + 1] || missing[end + 2]) end++;
    if (end - t >= 2)
      damage.push({
        kind: 'missing',
        fromMs: (t + (path[t] ?? 0)) * HOP_MS,
        toMs: (end + (path[end - 1] ?? 0)) * HOP_MS,
        sourceMs: t * HOP_MS
      });
    t = end;
  }
  for (let t = 1; t < source.frames; t++) {
    // A step of the delay over a few frames is one break.
    let end = t;
    while (end < source.frames && (path[end] ?? 0) > (path[end - 1] ?? 0)) end++;
    const grown = (path[end - 1] ?? 0) - (path[t - 1] ?? 0);
    const near = (from: number, to: number) => {
      for (let i = from; i < to; i++) if (speech(i)) return true;
      return false;
    };
    if (grown >= 3 && near(t - 10, t) && near(end, end + 10))
      damage.push({
        kind: 'break',
        fromMs: (t + (path[t - 1] ?? 0)) * HOP_MS,
        toMs: (t + (path[end - 1] ?? 0)) * HOP_MS,
        sourceMs: t * HOP_MS
      });
    if (end > t) t = end - 1;
  }
  if (waveform) {
    const match = waveformMatch(waveform.source, waveform.recording, path);
    // Unvoiced sounds come out of the codec as other noise even on a clean
    // line, so a frame is altered only against what it reaches there.
    const altered = (t: number) => {
      const value = match[t] ?? -1;
      const clean = waveform.clean[t] ?? -1;
      return value >= -0.5 && clean >= 0.8 && value < Math.min(0.75, clean - 0.2) && !missing[t];
    };
    for (let t = 0; t < source.frames; t++) {
      if (!altered(t)) continue;
      let end = t + 1;
      while (altered(end)) end++;
      if (end - t >= 2)
        damage.push({
          kind: 'altered',
          fromMs: (t + (path[t] ?? 0)) * HOP_MS,
          toMs: (end + (path[end - 1] ?? 0)) * HOP_MS,
          sourceMs: t * HOP_MS
        });
      t = end - 1;
    }
  }
  const delays = [...path].filter((_, t) => speech(t)).sort((a, b) => a - b);
  return {
    damage: damage.sort((a, b) => a.fromMs - b.fromMs),
    distances,
    path,
    delayMs: {
      median: (delays[Math.floor(delays.length / 2)] ?? 0) * HOP_MS,
      min: (delays[0] ?? 0) * HOP_MS,
      max: (delays.at(-1) ?? 0) * HOP_MS
    }
  };
}

/** Overlapping and touching damage as one stretch each: what a listener would call a hole. */
export function mergeDamage(damage: readonly Damage[], joinMs = 30): { fromMs: number; toMs: number }[] {
  const merged: { fromMs: number; toMs: number }[] = [];
  for (const { fromMs, toMs } of [...damage].sort((a, b) => a.fromMs - b.fromMs)) {
    const last = merged.at(-1);
    if (last && fromMs - last.toMs <= joinMs) last.toMs = Math.max(last.toMs, toMs);
    else merged.push({ fromMs, toMs });
  }
  return merged;
}

/** Which 20 ms slots of the source carry speech, for placing holes. */
export function speechSlots(source: Features): boolean[] {
  return Array.from(
    { length: Math.floor(source.frames / 2) },
    (_, slot) => Math.max(source.level[slot * 2] ?? 0, source.level[slot * 2 + 1] ?? 0) > SPEECH_DB
  );
}
