import assert from 'node:assert/strict';
import test from 'node:test';
import {
  earnsAntlers,
  earnsMidnight,
  earnsParty,
  exposedHat,
  forceHatSeason,
  isHatSeason,
  resolveHatTimeZone,
  seasonStart,
  newYearInstant,
  forceMidnightWindow,
  nextMidnightCheck
} from '../../../src/domains/hats/hats.policy.ts';

// Moscow is UTC+3 all year.
const moscow = (iso: string) => Date.parse(`${iso}+03:00`);

test('New Year 2027 runs only from 15 December 2026 to 14 January 2027 Moscow time', () => {
  assert.equal(isHatSeason(moscow('2025-12-15T00:00:00')), false);
  assert.equal(isHatSeason(moscow('2026-01-01T12:00:00')), false);
  assert.equal(isHatSeason(moscow('2026-12-14T23:59:59')), false);
  assert.equal(isHatSeason(moscow('2026-12-15T00:00:00')), true);
  assert.equal(isHatSeason(moscow('2027-01-01T12:00:00')), true);
  assert.equal(isHatSeason(moscow('2027-01-14T23:59:59')), true);
  assert.equal(isHatSeason(moscow('2027-01-15T00:00:00')), false);
  assert.equal(isHatSeason(moscow('2027-12-15T00:00:00')), false);
  assert.equal(isHatSeason(moscow('2028-01-01T12:00:00')), false);
});

test('the season start is the 15 December that opened the current season', () => {
  assert.equal(seasonStart(moscow('2026-12-20T10:00:00')), moscow('2026-12-15T00:00:00'));
  assert.equal(seasonStart(moscow('2027-01-10T10:00:00')), moscow('2026-12-15T00:00:00'));
});

test('a worn hat is exposed only inside the season', () => {
  assert.equal(exposedHat('santa', moscow('2026-12-20T10:00:00')), 'santa');
  assert.equal(exposedHat('santa', moscow('2027-02-01T10:00:00')), null);
  assert.equal(exposedHat('santa', moscow('2027-12-20T10:00:00')), null);
  assert.equal(exposedHat(null, moscow('2026-12-20T10:00:00')), null);
});

test('the midnight hat reads the local clock of the client: 07:59 on 1 January counts, 08:00 does not', () => {
  const berlin = 'Europe/Berlin';
  assert.equal(earnsMidnight(Date.parse('2027-01-01T06:59:59Z'), berlin), true);
  assert.equal(earnsMidnight(Date.parse('2027-01-01T07:00:00Z'), berlin), false);
  // 31 December 23:59 in Berlin is not yet 1 January.
  assert.equal(earnsMidnight(Date.parse('2026-12-31T22:59:00Z'), berlin), false);
  assert.equal(earnsMidnight(Date.parse('2027-01-01T00:00:00Z'), berlin), true);
  // The same instant is the afternoon of 1 January in Vladivostok.
  assert.equal(earnsMidnight(Date.parse('2027-01-01T06:59:59Z'), 'Asia/Vladivostok'), false);
  assert.equal(earnsMidnight(Date.parse('2026-01-01T00:00:00Z'), berlin), false);
  assert.equal(earnsMidnight(Date.parse('2028-01-01T00:00:00Z'), berlin), false);
});

test('an invalid or missing time zone falls back to Europe/Moscow', () => {
  assert.equal(resolveHatTimeZone('Europe/Berlin'), 'Europe/Berlin');
  assert.equal(resolveHatTimeZone('Not/AZone'), 'Europe/Moscow');
  assert.equal(resolveHatTimeZone(undefined), 'Europe/Moscow');
  assert.equal(resolveHatTimeZone('; DROP TABLE users'), 'Europe/Moscow');
  assert.equal(resolveHatTimeZone('x'.repeat(200)), 'Europe/Moscow');
});

test('the party hat needs three people and the antlers ten hours', () => {
  assert.equal(earnsParty(2), false);
  assert.equal(earnsParty(3), true);
  assert.equal(earnsAntlers(599), false);
  assert.equal(earnsAntlers(600), true);
});

test('a forced season (development) shows hats and counts antlers from the last 15 December outside the window', () => {
  const before = moscow('2026-12-09T12:00:00');
  try {
    forceHatSeason(true);
    assert.equal(isHatSeason(before), true);
    assert.equal(exposedHat('santa', before), 'santa');
    assert.equal(seasonStart(before), moscow('2025-12-15T00:00:00'));
    assert.equal(earnsMidnight(moscow('2028-01-01T01:00:00'), 'Europe/Moscow'), true);
  } finally {
    forceHatSeason(false);
  }
  assert.equal(isHatSeason(before), false);
  assert.equal(exposedHat('santa', before), null);
});

test('the new year instant is local midnight in any real zone, whatever its offset', () => {
  const cases: [string, string][] = [
    ['UTC', '2027-01-01T00:00:00Z'],
    ['Europe/Moscow', '2026-12-31T21:00:00Z'],
    ['Asia/Kolkata', '2026-12-31T18:30:00Z'],
    ['Pacific/Chatham', '2026-12-31T10:15:00Z'],
    ['Pacific/Kiritimati', '2026-12-31T10:00:00Z'],
    ['Etc/GMT+12', '2027-01-01T12:00:00Z'],
    // Summer time on 1 January: the offset differs from the standard one.
    ['America/Santiago', '2027-01-01T03:00:00Z'],
    ['europe/berlin', '2026-12-31T23:00:00Z']
  ];
  for (const [zone, instant] of cases) assert.equal(newYearInstant(zone), Date.parse(instant), zone);
});

test('without a real zone there is no new year instant, never a Moscow one', () => {
  for (const zone of [undefined, null, '', 'Not/AZone', '+03:00', 7]) assert.equal(newYearInstant(zone), undefined);
});

test('the forced midnight window earns at any moment and checks every minute', (t) => {
  t.after(() => forceMidnightWindow(false));
  const june = Date.parse('2026-06-10T15:20:30Z');
  assert.equal(earnsMidnight(june, 'UTC'), false);
  forceMidnightWindow(true);
  assert.equal(earnsMidnight(june, 'UTC'), true);
  assert.equal(nextMidnightCheck(june), Date.parse('2026-06-10T15:21:00Z'));
});
