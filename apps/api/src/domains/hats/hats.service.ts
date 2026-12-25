// The New Year hats: what an account wears, what it earned, and the earning
// rules fed by the voice roster (seats taken or held through midnight) and
// recorded stays. Every change reaches the account's own sockets as
// account.hats.updated and everyone else through the profile refresh.

import { ANTLERS_GOAL_MINUTES, HAT_IDS, canWearHat, type HatId, type MyHats } from '@voiceroom/shared/contracts/hats';
import { type Database, withTransaction } from '../../platform/db/kysely.ts';
import { DomainError } from '../../platform/http/domain-error.ts';
import type { AccountMessage } from '../../realtime/account-events.ts';
import {
  earnsAntlers,
  earnsMidnight,
  earnsParty,
  isHatSeason,
  resolveHatTimeZone,
  seasonStart
} from './hats.policy.ts';
import {
  grantHat,
  hideHatPromo,
  lockHatOwner,
  readHatState,
  saveHeartHat,
  saveWornHat,
  voiceMinutesSince
} from './hats.repository.ts';
import { recordPromoRedemption } from './promo.repository.ts';

export interface HatsServiceDeps {
  db(): Database;
  notify(userId: string, event: AccountMessage): void;
  /** Tells the account's live seats and its friends that its profile changed. */
  profileChanged(userId: string): Promise<void>;
  /** The people in the voice room with the most people the account sits in now, itself included; 0 when in none. */
  peopleInCall(userId: string): number;
  /** The client time zones of the voice seats the account is connected to now. */
  voiceTimeZones(userId: string): readonly string[];
  now?: (() => number) | undefined;
  /** A failed earning check must not fail a join or a leave; it is reported here. */
  reportFailure(error: unknown): void;
}

export function createHatsService(deps: HatsServiceDeps) {
  const now = deps.now ?? (() => Date.now());

  async function view(db: Database, userId: string, at: number): Promise<MyHats> {
    const state = await readHatState(db, userId);
    if (!state) throw new DomainError('account_not_found', 404, 'Аккаунт не найден');
    const season = isHatSeason(at);
    const minutes = season ? await voiceMinutesSince(db, userId, seasonStart(at)) : 0;
    return {
      season,
      worn: state.worn,
      heart: state.heart,
      promoHidden: state.promoHidden,
      earned: state.earned,
      progress: {
        antlersMinutes: state.earned.includes('antlers')
          ? ANTLERS_GOAL_MINUTES
          : Math.min(minutes, ANTLERS_GOAL_MINUTES),
        antlersGoalMinutes: ANTLERS_GOAL_MINUTES
      }
    };
  }

  const get = (userId: string) => view(deps.db(), userId, now());

  async function announce(userId: string, hats: MyHats, profile: boolean): Promise<void> {
    deps.notify(userId, { type: 'account.hats.updated', hats });
    if (profile) await deps.profileChanged(userId);
  }

  async function change(
    userId: string,
    apply: (tx: Database, state: NonNullable<Awaited<ReturnType<typeof readHatState>>>, at: number) => Promise<void>,
    profile = true
  ) {
    const at = now();
    const hats = await withTransaction(deps.db(), async (tx) => {
      if (!(await lockHatOwner(tx, userId))) throw new DomainError('account_not_found', 404, 'Аккаунт не найден');
      const state = await readHatState(tx, userId);
      if (!state) throw new DomainError('account_not_found', 404, 'Аккаунт не найден');
      await apply(tx, state, at);
      return view(tx, userId, at);
    });
    await announce(userId, hats, profile);
    return hats;
  }

  /** Wears a hat the account can wear, in the season; null takes it off at any time. */
  function setWorn(userId: string, hat: HatId | null) {
    return change(userId, async (tx, state, at) => {
      if (hat) {
        if (!isHatSeason(at)) throw new DomainError('hat_season_closed', 409, 'Праздничные шапки сейчас недоступны');
        if (!canWearHat(hat, state.earned))
          throw new DomainError('hat_not_available', 403, 'Эта шапка вам пока недоступна');
      }
      await saveWornHat(tx, userId, hat);
      // Choosing a hat answers the sidebar card, so it stays away after a later take-off.
      if (hat) await hideHatPromo(tx, userId, at);
    });
  }

  /** The sidebar card about hats was dismissed; it stays hidden on every device. */
  function hidePromo(userId: string) {
    return change(userId, (tx, _state, at) => hideHatPromo(tx, userId, at));
  }

  /** Locks, records and grants the catalogue at the time of this redemption. */
  function redeemPromo(userId: string, code: string) {
    return change(
      userId,
      async (tx, _state, at) => {
        const redemption = await recordPromoRedemption(tx, userId, code, at);
        if (redemption === 'not_found') throw new DomainError('promo_code_not_found', 404, 'Код не найден');
        if (redemption === 'already_used') throw new DomainError('promo_code_already_used', 409, 'Код уже использован');
        for (const hat of HAT_IDS) await grantHat(tx, userId, hat, at);
      },
      false
    );
  }

  /** The heart hat shows on the profile card after the season, so it may change at any time. */
  function setHeart(userId: string, hat: HatId | null) {
    return change(userId, async (tx, state) => {
      if (hat && !canWearHat(hat, state.earned)) {
        throw new DomainError('hat_not_available', 403, 'Эта шапка вам пока недоступна');
      }
      await saveHeartHat(tx, userId, hat);
    });
  }

  /** The hat a guest tried on, once, after registering; see ClaimGuestHatBody. */
  async function claim(userId: string, hat: HatId) {
    const at = now();
    const current = await get(userId);
    if (!current.season || current.worn) return current;
    const partyNow = hat === 'party' && earnsParty(deps.peopleInCall(userId));
    const midnightNow =
      hat === 'midnight' && deps.voiceTimeZones(userId).some((zone) => earnsMidnight(at, resolveHatTimeZone(zone)));
    const earnedNow = partyNow || midnightNow;
    return change(userId, async (tx, state) => {
      if (state.worn) return;
      if (earnedNow) await grantHat(tx, userId, hat, at);
      await saveWornHat(tx, userId, canWearHat(hat, state.earned) || earnedNow ? hat : 'santa');
      await hideHatPromo(tx, userId, at);
    });
  }

  async function grantAndAnnounce(userId: string, hat: HatId, at: number): Promise<void> {
    const db = deps.db();
    if (!(await grantHat(db, userId, hat, at))) return;
    await announce(userId, await view(db, userId, at), false);
  }

  // The check repeats every minute; an account leaves it once its grant is stored or under way.
  const midnightSettled = new Set<string>();

  /** Accounts in voice while their own clock earns the midnight hat. A failed grant is open to the next check. */
  async function voiceAtMidnight(userIds: ReadonlySet<string>, at: number): Promise<void> {
    for (const userId of userIds) {
      if (midnightSettled.has(userId)) continue;
      midnightSettled.add(userId);
      try {
        await grantAndAnnounce(userId, 'midnight', at);
      } catch (error) {
        midnightSettled.delete(userId);
        deps.reportFailure(error);
      }
    }
  }

  /**
   * A voice seat was taken. Everyone with an account in a room of three or more
   * earns the party hat; the joiner may earn the midnight hat from its own clock.
   */
  async function voiceJoined(input: {
    joinerUserId: string | null;
    roomAccountUserIds: readonly string[];
    people: number;
    timeZone?: string | undefined;
  }): Promise<void> {
    const at = now();
    if (!isHatSeason(at)) return;
    try {
      if (earnsParty(input.people)) {
        for (const userId of new Set(input.roomAccountUserIds)) await grantAndAnnounce(userId, 'party', at);
      }
      if (input.joinerUserId && earnsMidnight(at, resolveHatTimeZone(input.timeZone))) {
        await grantAndAnnounce(input.joinerUserId, 'midnight', at);
      }
    } catch (error) {
      deps.reportFailure(error);
    }
  }

  /** Stays were written to the voice history: those accounts may have reached 10 hours. */
  async function staysRecorded(userIds: readonly (string | null)[]): Promise<void> {
    const at = now();
    if (!isHatSeason(at)) return;
    for (const userId of new Set(userIds.filter((id): id is string => Boolean(id)))) {
      try {
        const db = deps.db();
        const state = await readHatState(db, userId);
        if (!state || state.earned.includes('antlers')) continue;
        if (earnsAntlers(await voiceMinutesSince(db, userId, seasonStart(at))))
          await grantAndAnnounce(userId, 'antlers', at);
      } catch (error) {
        deps.reportFailure(error);
      }
    }
  }

  return { get, setWorn, setHeart, hidePromo, redeemPromo, claim, voiceJoined, voiceAtMidnight, staysRecorded };
}

export type HatsService = ReturnType<typeof createHatsService>;
