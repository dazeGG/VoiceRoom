// An older page, a new message or an edit regroups the thread; the groups it
// did not touch keep their object, which is what lets Vue skip them.

import { expect, test } from 'vitest';
import type { DirectMessage } from '@/api/dm';
import { buildDmDays } from '@/features/home/components/lobby/dm/dm-groups';
import { keepGroups } from '@/shared/chat/keep-groups';

const NOON = new Date(2026, 5, 10, 12).getTime();
const message = (id: string, senderId: string, minutes: number): DirectMessage => ({
  id,
  senderId,
  recipientId: 'x',
  body: id,
  createdAt: NOON + minutes * 60_000,
  editedAt: null,
  readAt: null,
  invite: null
});
const build = (items: DirectMessage[]) => buildDmDays(items, 'me', '');

test('an older page of the same day keeps the day key and every group already shown', () => {
  const shown = [message('b1', 'me', 10), message('b2', 'ada', 11), message('b3', 'me', 12)];
  const before = build(shown);
  const after = keepGroups(before, build([message('a1', 'ada', 1), message('a2', 'me', 2), ...shown.slice(1)]));
  expect(after.map((day) => day.key)).toEqual(before.map((day) => day.key));
  expect(after[0]?.groups.at(-1)).toBe(before[0]?.groups.at(-1));
  expect(after[0]?.groups.at(-2)).toBe(before[0]?.groups.at(-2));
});

test('only the group of an edited or added message is a new object', () => {
  const [first, second, third] = [message('m1', 'me', 1), message('m2', 'ada', 2), message('m3', 'me', 3)];
  const before = build([first, second, third]);
  const after = keepGroups(before, build([first, { ...second, body: 'edited' }, third, message('m4', 'me', 4)]));
  const same = after[0]?.groups.map((group, index) => group === before[0]?.groups[index]);
  expect(same).toEqual([true, false, false]);
  expect(after[0]?.groups[1]?.bubbles[0].body).toBe('edited');
});
