import assert from 'node:assert/strict';
import test from 'node:test';
import { Value } from 'typebox/value';
import { AcquisitionReport, SiteAnalyticsIntake } from '../src/contracts/metrics.ts';
import { CreateRoomBody, ROOM_CREATION_BUTTONS } from '../src/contracts/rooms.ts';

test('room creation clients can omit the attribution button or submit a known one', () => {
  assert.ok(Value.Check(CreateRoomBody, { isStatic: false }));
  for (const button of ROOM_CREATION_BUTTONS) assert.ok(Value.Check(CreateRoomBody, { button }));
  assert.equal(Value.Check(CreateRoomBody, { button: 'arbitrary' }), false);
});

test('site analytics accepts create-room events and the acquisition report accepts older API responses', () => {
  assert.ok(
    Value.Check(SiteAnalyticsIntake, {
      page: '/screen-sharing',
      source: 'direct',
      event: 'create_room',
      visit: '00000000-0000-4000-8000-000000000001'
    })
  );
  const click = { clicks: 0, visits: 0, rate: 0 };
  const oldReport = {
    ok: true,
    available: true,
    from: '2026-12-01',
    to: '2026-12-01',
    trackingSince: '2026-12-01',
    provisional: false,
    pageviews: 1,
    visits: 1,
    sources: [],
    download: click,
    openInBrowser: click,
    days: [{ date: '2026-12-01', pageviews: 1, visits: 1, downloadClicks: 0, browserClicks: 0 }]
  };
  assert.ok(Value.Check(AcquisitionReport, oldReport));
  assert.ok(Value.Check(AcquisitionReport, { ...oldReport, createRoom: click }));
});
