import assert from 'node:assert/strict';
import test from 'node:test';
import {
  conversionTotals,
  conversionWeeks,
  identityResolver,
  type ConversionInput
} from '../../../src/domains/admin/metrics-conversion.policy.ts';
import { DAY_MS, moscowDay, moscowWeek } from '../../../src/domains/admin/metrics-calendar.policy.ts';

test('weak link conflict expires, future observations are ignored and strong links win', () => {
  const asOf = Date.parse('2027-01-10T00:00Z');
  const weak = [
    { guest: 'guest', account: 'one', at: asOf - 89 * DAY_MS },
    { guest: 'guest', account: 'two', at: asOf - DAY_MS }
  ];
  assert.equal(identityResolver([], weak, asOf)('guest:guest'), 'guest:guest');
  assert.equal(identityResolver([], weak, asOf + DAY_MS)('guest:guest'), 'account:two');
  assert.equal(identityResolver([], weak, asOf - 2 * DAY_MS)('guest:guest'), 'account:one');
  assert.equal(
    identityResolver([{ guest: 'guest', account: 'strong', at: asOf }], weak, asOf)('guest:guest'),
    'account:strong'
  );
});

test('strict funnel requires ordered attempts, confirmed continuous overlap and in-window registration', () => {
  const start = Date.parse('2027-01-04T12:00Z');
  const week = moscowWeek(moscowDay(start));
  const event = (person: string, room: string, offset: number) => ({ person, room, at: start + offset });
  const stay = (person: string, room: string, from: number, to: number) => ({
    ...event(person, room, from),
    left: start + to
  });
  const strong = (guest: string, offset: number) => ({ guest, account: guest, at: start + offset });
  const input: ConversionInput = {
    opens: [
      { ...event('guest:a', 'self', 0), creator: 'account:a' },
      event('guest:a', 'first', 1),
      { ...event('guest:a', 'second', 2), creator: 'account:someone' },
      event('guest:b', 'gaps', 0),
      event('guest:c', 'alone', 0),
      event('guest:d', 'late', 0)
    ],
    attempts: [event('guest:a', 'first', 10), event('guest:b', 'gaps', 10), event('guest:d', 'late', 10)],
    stays: [
      stay('guest:a', 'first', 20, 600_000),
      stay('peer1', 'first', 20, 145_000),
      stay('peer2', 'first', 145_000, 320_000),
      stay('guest:b', 'gaps', 20, 600_000),
      stay('peer1', 'gaps', 20, 145_000),
      stay('peer2', 'gaps', 145_001, 320_001),
      stay('guest:c', 'alone', 20, 600_000),
      stay('account:c', 'alone', 20, 600_000),
      stay('guest:d', 'late', 20, 600_000),
      stay('peer1', 'late', 20, 600_000)
    ],
    creators: [{ ...event('account:a', 'self', 0) }, { ...event('account:someone', 'second', 0) }],
    strong: [strong('a', 500_000), strong('c', 500_000), strong('d', 30 * DAY_MS)],
    registrations: [
      { account: 'a', source: 'invite', at: start + 500_000 },
      { account: 'c', source: 'unknown', at: start + 500_000 }
    ]
  };
  const totals = conversionTotals(conversionWeeks(input, start + 31 * DAY_MS).get(week));
  assert.deepEqual(totals.funnel, { entries: 4, attempts: 3, admissions: 3, activations: 2 });
  assert.deepEqual(totals.registration, { afterActivation: 1, withoutActivation: 1 });
  assert.equal(totals.virality.knownCreators.guestArrivals, 1);
  assert.equal(totals.virality.knownCreators.linkedRegistrations, 0);
  assert.equal(totals.virality.unknownCreators.linkedRegistrations, 2);
});

test('an attempt after all admissions is out of order even when the link request arrived late', () => {
  const at = Date.parse('2027-01-04T12:00Z');
  const person = 'guest:person';
  const room = 'main';
  const week = moscowWeek(moscowDay(at));
  const match = { person, room };
  const before = { ...match, at: at + 1_000 };
  const totals = conversionTotals(
    conversionWeeks(
      {
        opens: [{ ...match, at: at + 10_000 }],
        attempts: [{ ...match, at: at + 2_000 }],
        stays: [
          { ...before, left: at + 600_000 },
          { ...match, at: at + 1_500, left: at + 600_000 }
        ],
        creators: [],
        strong: [],
        registrations: []
      },
      at + DAY_MS
    ).get(week)
  );
  assert.equal(totals.funnel.attempts, 1);
  assert.equal(totals.funnel.admissions, 0);
  assert.equal(totals.funnel.activations, 0);
});

test('a link received two minutes after the attempt can complete the voice funnel', () => {
  const at = Date.parse('2027-01-04T12:00Z');
  const entrant = { person: 'guest:entrant', room: 'main' };
  const week = moscowWeek(moscowDay(at));
  const input: ConversionInput = {
    opens: [{ ...entrant, at: at + 120_000 }],
    attempts: [{ ...entrant, at }],
    stays: [entrant, { ...entrant, person: 'guest:peer' }].map((person) => ({
      ...person,
      at: at + 10,
      left: at + 300_010
    })),
    creators: [],
    strong: [],
    registrations: []
  };
  const funnel = () => conversionTotals(conversionWeeks(input, at + DAY_MS).get(week)).funnel;
  assert.deepEqual(funnel(), { entries: 1, attempts: 1, admissions: 1, activations: 1 });
  input.opens = [{ ...entrant, at: at + 120_001 }];
  assert.deepEqual(funnel(), { entries: 1, attempts: 0, admissions: 0, activations: 0 });
});
