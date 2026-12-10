import type { HatId } from '@voiceroom/shared/contracts/hats';
import { isNewYearSeason } from './new-year';

/**
 * The hat a profile card shows: the worn hat in the season, and after it the
 * hat marked with the heart, the only one that outlives the season.
 */
export function cardHat(person: { hat?: HatId | null | undefined; heartHat?: HatId | null | undefined }): HatId | null {
  return (isNewYearSeason() ? person.hat : person.heartHat) ?? null;
}
