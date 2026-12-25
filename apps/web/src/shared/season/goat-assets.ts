import goatIntroPicture from '@/assets/new-year/goat-intro.webp';
import goatIntroVideo from '@/assets/new-year/goat-intro.webm';
import goatLoopPicture from '@/assets/new-year/goat-loop.webp';
import goatLoopVideo from '@/assets/new-year/goat-loop.webm';
import goatStill2026 from '@/assets/new-year/goat-2026.webp';
import goatStill2027 from '@/assets/new-year/goat-2027.webp';

/** Addresses only: a file is downloaded when something shows it. */
export const GOAT = {
  introVideo: goatIntroVideo,
  loopVideo: goatLoopVideo,
  introPicture: goatIntroPicture,
  loopPicture: goatLoopPicture,
  still2026: goatStill2026,
  still2027: goatStill2027
};

/** The seven is in place this far into the intro, so the intro starts this much before midnight. */
export const GOAT_CUE_SECONDS = 4.1;
export const GOAT_INTRO_SECONDS = 5.68;

/** Safari and every browser on iOS have no transparent WebM and get the animated pictures. */
export function needsGoatPictures(): boolean {
  const agent = navigator.userAgent;
  return /iPad|iPhone|iPod/.test(agent) || (/Safari/.test(agent) && !/Chrome|Chromium|Android/.test(agent));
}

/** Warms the cache shortly before the countdown, so the intro starts on time. */
export function preloadGoat(): void {
  const pictures = needsGoatPictures();
  const files = [
    GOAT.still2026,
    pictures ? GOAT.introPicture : GOAT.introVideo,
    pictures ? GOAT.loopPicture : GOAT.loopVideo
  ];
  for (const file of files) {
    void fetch(file)
      .then((response) => response.blob())
      .catch(() => {});
  }
}
