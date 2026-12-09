import {
  MyHatsResponse,
  SetHeartHatBody,
  SetWornHatBody,
  type HatId,
  type MyHats
} from '@voiceroom/shared/contracts/hats';
import { api } from './client';

export async function fetchMyHats(signal?: AbortSignal): Promise<MyHats> {
  return (await api.get('/api/hats', MyHatsResponse, { signal })).hats;
}

/** Wears a hat; null takes it off. Only the season allows a change. */
export async function putWornHat(hat: HatId | null): Promise<MyHats> {
  return (await api.put('/api/hats/worn', MyHatsResponse, { hat }, { bodySchema: SetWornHatBody })).hats;
}

/** Marks the hat that stays on the profile card after the season; null clears it. */
export async function putHeartHat(hat: HatId | null): Promise<MyHats> {
  return (await api.put('/api/hats/heart', MyHatsResponse, { hat }, { bodySchema: SetHeartHatBody })).hats;
}

/** Hides the sidebar card about hats on every device. */
export async function postHatPromoHidden(): Promise<MyHats> {
  return (await api.post('/api/hats/promo-hidden', MyHatsResponse)).hats;
}
