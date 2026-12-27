import { VOICE_PEAK_MAX } from '@voiceroom/shared/contracts/media';

const BARS = 48;

/** The waveform a message carries: a fixed number of bars, scaled to its own loudest moment. */
export function voicePeaks(levels: readonly number[], bars = BARS): number[] {
  if (!levels.length) return Array.from({ length: bars }, () => 0);
  // A nearly silent recording is not blown up to full height.
  const loudest = levels.reduce((most, level) => Math.max(most, level), 0.1);
  return Array.from({ length: bars }, (_, index) => {
    const from = Math.floor((index * levels.length) / bars);
    const to = Math.max(from + 1, Math.floor(((index + 1) * levels.length) / bars));
    const peak = levels.slice(from, to).reduce((most, level) => Math.max(most, level), 0);
    return Math.min(VOICE_PEAK_MAX, Math.max(0, Math.round((peak / loudest) * VOICE_PEAK_MAX)));
  });
}
