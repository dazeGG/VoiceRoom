import { Type, type Static } from 'typebox';
import { MyHats } from './hats.ts';
import { Ok } from './http.ts';

export const PROMO_CODE_MAX_LENGTH = 128;
export const PromoReward = Type.Literal('all_hats');
export type PromoReward = Static<typeof PromoReward>;

export const RedeemPromoBody = Type.Object({
  code: Type.String({ minLength: 1, maxLength: PROMO_CODE_MAX_LENGTH })
});
export type RedeemPromoBody = Static<typeof RedeemPromoBody>;

export const RedeemPromoResponse = Ok({ reward: PromoReward, hats: MyHats });
export type RedeemPromoResponse = Static<typeof RedeemPromoResponse>;
