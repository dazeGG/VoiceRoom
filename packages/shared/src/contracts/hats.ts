// New Year avatar hats: the ids, how a hat is earned, what the signed-in
// account sees of its own hats and the small fields other people's payloads carry.
//
// Two fields travel with an account on avatar surfaces:
// - `hat`: the hat worn in the season (15 Dec - 14 Jan, Europe/Moscow). The server
//   answers null once the season is over, so a client never compares dates.
// - `heartHat`: the hat marked with the heart. It stays after the season and is
//   only sent where a profile card is built from the payload (users, members,
//   DM peers), never on voice peers or chat messages.
// Both are optional on the wire: an older server sends neither, and a client
// reads absent as null.

import { Type, type Static } from 'typebox';
import { Nullable, Ok } from './http.ts';

export const HAT_IDS = ['santa', 'knit', 'party', 'antlers', 'midnight'] as const;
export const FREE_HAT_IDS = ['santa', 'knit'] as const;
export const EARNED_HAT_IDS = ['party', 'antlers', 'midnight'] as const;

export const HatId = Type.Union([
  Type.Literal('santa'),
  Type.Literal('knit'),
  Type.Literal('party'),
  Type.Literal('antlers'),
  Type.Literal('midnight')
]);
export type HatId = (typeof HAT_IDS)[number];

/** Voice time since 15 December that earns the antlers. */
export const ANTLERS_GOAL_MINUTES = 600;
/** People in one call (the wearer included) that earn the party hat. */
export const PARTY_MIN_PEOPLE = 3;
/** The zone used while the client sends none or an invalid one. */
export const DEFAULT_HAT_TIME_ZONE = 'Europe/Moscow';

export function isHatId(value: unknown): value is HatId {
  return typeof value === 'string' && (HAT_IDS as readonly string[]).includes(value);
}

export function isFreeHat(hat: HatId): boolean {
  return (FREE_HAT_IDS as readonly string[]).includes(hat);
}

/** What an account can wear: the free hats and the ones it earned. */
export function canWearHat(hat: HatId, earned: readonly HatId[]): boolean {
  return isFreeHat(hat) || earned.includes(hat);
}

/** The hat fields other accounts' payloads carry; see the file comment. */
export const HatFields = {
  hat: Type.Optional(Nullable(HatId)),
  heartHat: Type.Optional(Nullable(HatId))
};

/** The signed-in account's own hats. `worn` is kept as chosen after the season too; then `season` is false and nobody sees it. */
export const MyHats = Type.Object({
  season: Type.Boolean(),
  worn: Nullable(HatId),
  heart: Nullable(HatId),
  /** Only the hats earned by a rule; `santa` and `knit` are always available. */
  earned: Type.Array(HatId),
  progress: Type.Object({
    antlersMinutes: Type.Integer({ minimum: 0 }),
    antlersGoalMinutes: Type.Literal(ANTLERS_GOAL_MINUTES)
  })
});
export type MyHats = Static<typeof MyHats>;

/** GET /api/hats and every change: the account's hats after it. */
export const MyHatsResponse = Ok({ hats: MyHats });
export type MyHatsResponse = Static<typeof MyHatsResponse>;

/** An IANA zone name such as Europe/Berlin; the server validates it and falls back to Europe/Moscow. */
const TimeZone = Type.Optional(Type.String({ maxLength: 64 }));

/** PUT /api/hats/worn: null takes the hat off. Only the season allows a change. */
export const SetWornHatBody = Type.Object({ hat: Nullable(HatId) });
export type SetWornHatBody = Static<typeof SetWornHatBody>;

/** PUT /api/hats/heart: null clears the heart. Any hat the account can wear may carry it, in or out of the season. */
export const SetHeartHatBody = Type.Object({ hat: Nullable(HatId) });
export type SetHeartHatBody = Static<typeof SetHeartHatBody>;

/**
 * POST /api/hats/claim: the hat a guest tried on, sent once after the guest
 * registered. A hat the account has not earned becomes `santa`, except `party`
 * while the account is in a call of three or more. Answers the current hats
 * unchanged once the account has a worn hat or the season is over.
 */
export const ClaimGuestHatBody = Type.Object({ hat: HatId, timeZone: TimeZone });
export type ClaimGuestHatBody = Static<typeof ClaimGuestHatBody>;

/** Sent to every socket of the account when its hats change (chosen, heart, or newly earned). */
export const HatsUpdatedEvent = Type.Object({ hats: MyHats });
export type HatsUpdatedEvent = Static<typeof HatsUpdatedEvent>;
