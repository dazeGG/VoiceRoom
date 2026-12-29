import goatCheerPicture from '@/assets/new-year/goat-cheer.webp';
import goatCheerVideo from '@/assets/new-year/goat-cheer.webm';
import goatIntroPicture from '@/assets/new-year/goat-intro.webp';
import goatIntroVideo from '@/assets/new-year/goat-intro.webm';
import goatLoopPicture from '@/assets/new-year/goat-loop.webp';
import goatLoopVideo from '@/assets/new-year/goat-loop.webm';
import goatRestPicture from '@/assets/new-year/goat-rest.webp';
import goatRestVideo from '@/assets/new-year/goat-rest.webm';
import goatStill2026 from '@/assets/new-year/goat-2026.webp';
import goatStill2027 from '@/assets/new-year/goat-2027.webp';

/** The six flies out and the seven lands; one jump of joy; the hooves go down; the goat just sits there. */
export const GOAT_CLIPS = ['intro', 'cheer', 'rest', 'loop'] as const;
export type GoatClip = (typeof GOAT_CLIPS)[number];

/** Addresses only: a file is downloaded when something shows it. */
export const GOAT = {
  videos: { intro: goatIntroVideo, cheer: goatCheerVideo, rest: goatRestVideo, loop: goatLoopVideo },
  pictures: { intro: goatIntroPicture, cheer: goatCheerPicture, rest: goatRestPicture, loop: goatLoopPicture },
  still2026: goatStill2026,
  still2027: goatStill2027
};

/** The six is knocked out this far into the intro. That is midnight, so the intro starts this much before it. */
export const GOAT_CUE_SECONDS = 1.433;
export const GOAT_INTRO_SECONDS = 127 / 30;
/** A jump lasts a bar of the song, and the goat jumps until the last chord. */
const JUMP_SECONDS = 1.4;
export const GOAT_CHEER_ENDS = GOAT_INTRO_SECONDS + 17 * JUMP_SECONDS;
export const GOAT_REST_ENDS = GOAT_CHEER_ENDS + 42 / 30;

/** What the goat does `at` seconds after the start of the intro: how far into the clip that is and how much is left of it. */
export function goatMoment(at: number): { clip: GoatClip; from: number; left: number } {
  if (at < GOAT_INTRO_SECONDS) return { clip: 'intro', from: at, left: GOAT_INTRO_SECONDS - at };
  if (at < GOAT_CHEER_ENDS) {
    const from = (at - GOAT_INTRO_SECONDS) % JUMP_SECONDS;
    return { clip: 'cheer', from, left: JUMP_SECONDS - from };
  }
  if (at < GOAT_REST_ENDS) return { clip: 'rest', from: at - GOAT_CHEER_ENDS, left: GOAT_REST_ENDS - at };
  return { clip: 'loop', from: at - GOAT_REST_ENDS, left: Infinity };
}

/** Safari and every browser on iOS have no transparent WebM and get the animated pictures. */
export function needsGoatPictures(): boolean {
  const agent = navigator.userAgent;
  return /iPad|iPhone|iPod/.test(agent) || (/Safari/.test(agent) && !/Chrome|Chromium|Android/.test(agent));
}

/** Warms the cache shortly before the countdown, so the intro starts on time. */
export function preloadGoat(): void {
  const clips = needsGoatPictures() ? GOAT.pictures : GOAT.videos;
  const files = [GOAT.still2026, ...GOAT_CLIPS.map((clip) => clips[clip])];
  for (const file of files) {
    void fetch(file)
      .then((response) => response.blob())
      .catch(() => {});
  }
}
