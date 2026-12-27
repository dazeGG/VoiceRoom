import { test } from 'vitest';
import assert from 'node:assert/strict';
import type { AnchoredHistoryPage } from '@/shared/chat/anchored-history';

test('G28-A01 older loads are single-flight, deduplicated and preserve the scroll anchor', async () => {
  const { createAnchoredHistory } = await import('@/shared/chat/anchored-history');
  let olderCalls = 0;
  const history = createAnchoredHistory<{ id: string; createdAt: number }>({
    compare: (left, right) => left.createdAt - right.createdAt,
    loadPage: async (_scope, request) =>
      request.mode === 'latest'
        ? { messages: [{ id: 'new', createdAt: 2 }], pageInfo: { before: 'before', hasMoreBefore: true } }
        : ((olderCalls += 1),
          {
            messages: [
              { id: 'old', createdAt: 1 },
              { id: 'new', createdAt: 2 }
            ],
            pageInfo: { before: undefined, hasMoreBefore: false }
          })
  });
  await history.open('room');
  // The height follows what is shown; the reader scrolls on while the page is on its way.
  const scroller = {
    scrollTop: 20,
    get scrollHeight() {
      return 40 + 60 * history.state.messages.length;
    }
  };
  const first = history.loadOlder(scroller);
  const second = history.loadOlder(scroller);
  scroller.scrollTop = 35;
  await Promise.all([first, second]);
  assert.equal(olderCalls, 1);
  assert.deepEqual(
    history.state.messages.map((item) => item.id),
    ['old', 'new']
  );
  assert.equal(scroller.scrollTop, 95);
});

test('G28-A02 switching room cancels stale history results', async () => {
  const { createAnchoredHistory } = await import('@/shared/chat/anchored-history');
  let resolveOld: ((page: AnchoredHistoryPage<{ id: string }>) => void) | undefined;
  const oldPage = new Promise<AnchoredHistoryPage<{ id: string }>>((resolve) => {
    resolveOld = resolve;
  });
  const history = createAnchoredHistory({
    loadPage: (scope) =>
      scope === 'old'
        ? oldPage
        : Promise.resolve({ messages: [{ id: 'new-room' }], pageInfo: { hasMoreBefore: false } })
  });
  const oldOpen = history.open('old');
  await history.open('new');
  resolveOld?.({ messages: [{ id: 'stale' }], pageInfo: { hasMoreBefore: false } });
  await oldOpen;
  assert.deepEqual(
    history.state.messages.map((item) => item.id),
    ['new-room']
  );
});
