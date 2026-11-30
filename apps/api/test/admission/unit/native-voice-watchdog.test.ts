import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import {
  createNativeVoiceWatchdog,
  type CompanionWindow,
  MAX_NATIVE_VOICE_WATCHES
} from '../../../src/domains/admission/native-voice-watchdog.service.ts';

test('the watchdog cuts a live tunnel when a refresh returns a deadline that has passed', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1_000 });
  const removed: unknown[] = [];
  const watchdog = createNativeVoiceWatchdog({
    async remove(room, identity, media) {
      removed.push({ room, identity, media });
    },
    report(error) {
      assert.fail(String(error));
    }
  });
  watchdog.start();
  t.after(() => watchdog.stop());
  const participant = {
    room: 'room',
    identity: 'native-peer#voice.lease',
    media: { region: 'moscow', revision: 2 }
  } as const;
  const window = { ...participant, deadline: 6_000, expiresAt: 61_000 };
  let closed = false;
  assert.ok(
    watchdog.track(
      window,
      async () => ({ deadline: 1_900, expiresAt: 61_000 }),
      () => {
        closed = true;
      }
    )
  );
  t.mock.timers.tick(1_000);
  await setImmediate();
  assert.ok(closed);
  assert.deepEqual(removed, [participant]);
  assert.equal(watchdog.allows(window), false);

  // Recovery can find this participant again before the original drain finishes.
  // It must not start a second removal or reset the pending drain.
  t.mock.timers.tick(1_000);
  assert.ok(watchdog.recover(window, undefined, async () => null));
  assert.deepEqual(removed, [participant]);
  t.mock.timers.tick(6_000);
  await setImmediate();
  assert.deepEqual(removed, [participant, participant]);
});

test('the gate caps watch count, concurrent removals and time spent retrying', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1_000 });
  const pending: (() => void)[] = [];
  const finals = new Set<string>();
  const watchdog = createNativeVoiceWatchdog({
    remove: async () =>
      new Promise<void>((_, reject) => pending.push(() => reject(new Error('RoomService unavailable')))),
    report: (_error, { identity }, final) => {
      if (final) {
        assert.ok(!finals.has(identity), 'each watch gets only one final attempt');
        finals.add(identity);
      }
    }
  });
  watchdog.start();
  t.after(() => watchdog.stop());
  const media: CompanionWindow['media'] = { region: 'spb', revision: 0 };
  for (let index = 0; index < MAX_NATIVE_VOICE_WATCHES; index += 1) {
    assert.equal(
      watchdog.recover({ room: 'room', identity: `peer#voice.${index}`, media }, undefined, async () => null),
      true
    );
  }
  const overflow = { room: 'room', identity: 'overflow#voice.pending', media };
  assert.equal(
    watchdog.recover(overflow, undefined, async () => null),
    false
  );
  assert.equal(watchdog.allows({ ...overflow, deadline: 6_000, expiresAt: 60_000 }), false);
  assert.equal(watchdog.metrics().watches, MAX_NATIVE_VOICE_WATCHES);
  assert.equal(pending.length, 8);

  for (let second = 0; second < 125; second += 1) {
    t.mock.timers.tick(1_000);
    do {
      assert.ok(pending.length <= 8);
      for (const fail of pending.splice(0)) fail();
      await setImmediate();
    } while (pending.length > 0);
  }
  assert.equal(finals.size, MAX_NATIVE_VOICE_WATCHES);
  assert.deepEqual(watchdog.metrics(), { watches: 0, exhausted: MAX_NATIVE_VOICE_WATCHES });
  assert.equal(
    watchdog.recover(overflow, undefined, async () => null),
    true
  );
  for (const fail of pending.splice(0)) fail();
  await setImmediate();
});
