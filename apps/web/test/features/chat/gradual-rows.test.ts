import { effectScope, nextTick, ref, shallowRef } from 'vue';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useGradualList, useGradualRows } from '@/shared/chat/use-gradual-rows';

const numbers = (count: number) => Array.from({ length: count }, (_, index) => index);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(count: number, options: { whole?: boolean; pinned?: boolean } = {}) {
  const rows = shallowRef(numbers(count));
  const whole = ref(options.whole ?? false);
  const element = document.createElement('div');
  const scope = effectScope();
  const shown = scope.run(() =>
    useGradualRows({
      rows: () => rows.value,
      whole: () => whole.value,
      scroll: { pinned: options.pinned ?? true, element }
    })
  );
  if (!shown) throw new Error('the scope did not run');
  Object.defineProperty(element, 'scrollHeight', { get: () => shown.value.length * 100 });
  return { rows, whole, element, shown, scope };
}

test('a long page starts with its newest messages and gets the earlier ones in steps', async () => {
  const { shown, rows, scope } = setup(50);
  expect(shown.value.length).toBeLessThan(20);
  expect(shown.value.at(-1)).toBe(49);
  const first = shown.value.length;
  await vi.advanceTimersToNextTimerAsync();
  expect(shown.value.length).toBeGreaterThan(first);
  expect(shown.value.length).toBeLessThan(50);
  await vi.runAllTimersAsync();
  expect(shown.value).toEqual(numbers(50));

  // The next conversation starts over.
  rows.value = [];
  await nextTick();
  rows.value = numbers(40);
  expect(shown.value).toHaveLength(first);
  scope.stop();
});

test('a view that goes to one message gets every row at once', () => {
  const { shown, scope } = setup(50, { whole: true });
  expect(shown.value).toHaveLength(50);
  scope.stop();
});

test('a reader who already scrolled up stays at the same message while rows join above', async () => {
  const { shown, element, scope } = setup(50, { pinned: false });
  element.scrollTop = 300;
  const fromEnd = element.scrollHeight - element.scrollTop;
  await vi.advanceTimersToNextTimerAsync();
  await nextTick();
  expect(shown.value.length * 100 - element.scrollTop).toBe(fromEnd);
  await vi.runAllTimersAsync();
  expect(5000 - element.scrollTop).toBe(fromEnd);
  scope.stop();
});

test('a list starts with its first rows, takes updates during the steps and then changes at once', async () => {
  const rows = shallowRef<number[]>([]);
  const scope = effectScope();
  const shown = scope.run(() => useGradualList(() => rows.value, 12));
  if (!shown) throw new Error('the scope did not run');
  rows.value = numbers(40);
  await nextTick();
  expect(shown.value).toEqual(numbers(12));
  await vi.advanceTimersToNextTimerAsync();
  expect(shown.value.length).toBeGreaterThan(12);
  expect(shown.value.length).toBeLessThan(40);

  // A row moves to the top while the rest is still on its way.
  rows.value = [39, ...numbers(39)];
  await nextTick();
  expect(shown.value[0]).toBe(39);
  await vi.runAllTimersAsync();
  expect(shown.value).toEqual(rows.value);

  rows.value = numbers(100);
  expect(shown.value).toHaveLength(100);
  scope.stop();
});
