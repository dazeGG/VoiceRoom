import assert from 'node:assert/strict';
import test from 'node:test';
import { Value } from 'typebox/value';
import {
  ANTLERS_GOAL_MINUTES,
  ClaimGuestHatBody,
  HAT_IDS,
  MyHatsResponse,
  SetHeartHatBody,
  SetWornHatBody,
  canWearHat,
  isFreeHat,
  isHatId
} from '../src/contracts/hats.ts';
import { PublicPeer } from '../src/contracts/rooms.ts';
import { PublicUser } from '../src/contracts/users.ts';
import { parseServerFrame } from '../src/realtime.ts';

const user = {
  id: 'u1',
  login: 'ann',
  displayName: 'Ann',
  avatarUrl: null,
  avatarAccent: null,
  avatarColorKey: 'blue',
  presenceStatus: 'online',
  doNotDisturb: false,
  createdAt: null
};
const hats = {
  season: true,
  worn: 'santa',
  heart: null,
  earned: ['party'],
  progress: { antlersMinutes: 12, antlersGoalMinutes: ANTLERS_GOAL_MINUTES }
};

test('free hats are always wearable and earned hats only once earned', () => {
  assert.deepEqual(
    HAT_IDS.filter((hat) => canWearHat(hat, [])),
    ['santa', 'knit']
  );
  assert.equal(canWearHat('party', ['party']), true);
  assert.equal(canWearHat('antlers', ['party']), false);
  assert.equal(isFreeHat('knit'), true);
  assert.equal(isHatId('sombrero'), false);
});

test('a profile from an older server without hat fields still validates, and hat ids are checked', () => {
  assert.equal(Value.Check(PublicUser, user), true);
  assert.equal(Value.Check(PublicUser, { ...user, hat: 'knit', heartHat: null }), true);
  assert.equal(Value.Check(PublicUser, { ...user, hat: 'sombrero' }), false);
  const peer = {
    accountUserId: '',
    avatarAccent: null,
    avatarColorKey: 'blue',
    avatarUrl: null,
    id: 'p',
    serverMuted: false
  };
  assert.equal(Value.Check(PublicPeer, peer), true);
  assert.equal(Value.Check(PublicPeer, { ...peer, hat: 'party' }), true);
  assert.equal(Value.Check(PublicPeer, { ...peer, hat: 'nope' }), false);
  assert.equal(Value.Check(PublicPeer, { ...peer, newYearAt: 1_798_750_800_000 }), true);
  assert.equal(Value.Check(PublicPeer, { ...peer, newYearAt: 1.5 }), false);
});

test('request bodies take a hat or null, and the claim needs a hat', () => {
  assert.equal(Value.Check(SetWornHatBody, { hat: null }), true);
  assert.equal(Value.Check(SetWornHatBody, { hat: 'antlers' }), true);
  assert.equal(Value.Check(SetWornHatBody, { hat: 'x' }), false);
  assert.equal(Value.Check(SetHeartHatBody, { hat: 'midnight' }), true);
  assert.equal(Value.Check(ClaimGuestHatBody, { hat: 'santa' }), true);
  assert.equal(Value.Check(ClaimGuestHatBody, { hat: null }), false);
  assert.equal(Value.Check(MyHatsResponse, { ok: true, hats }), true);
  assert.equal(
    Value.Check(MyHatsResponse, {
      ok: true,
      hats: { ...hats, progress: { antlersMinutes: -1, antlersGoalMinutes: 600 } }
    }),
    false
  );
});

test('the hats event is a valid server frame', () => {
  const frame = { type: 'account.hats.updated', payload: { hats } };
  assert.deepEqual(parseServerFrame(frame), { ok: true, frame });
});
