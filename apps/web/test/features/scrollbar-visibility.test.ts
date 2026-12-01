import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { installScrollbarVisibility } from '@/platform/scrollbar-visibility';

const active = 'scrollbar--scrolling';

beforeAll(() => {
  vi.stubGlobal('CSS', { supports: () => true });
  installScrollbarVisibility(document);
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

test('marks only the scrolling element and extends its timeout on the next scroll', () => {
  vi.useFakeTimers();
  const parent = document.body.appendChild(document.createElement('div'));
  const child = parent.appendChild(document.createElement('div'));

  child.dispatchEvent(new Event('scroll'));
  expect(child.classList.contains(active)).toBe(true);
  expect(parent.classList.contains(active)).toBe(false);
  vi.advanceTimersByTime(600);
  child.dispatchEvent(new Event('scroll'));
  parent.dispatchEvent(new Event('scroll'));
  vi.advanceTimersByTime(500);
  expect(child.classList.contains(active)).toBe(true);
  expect(parent.classList.contains(active)).toBe(true);
  vi.advanceTimersByTime(500);
  expect(child.classList.contains(active)).toBe(false);
  expect(parent.classList.contains(active)).toBe(false);
});

test('marks the document scrolling element for viewport scrolling', () => {
  vi.useFakeTimers();
  Object.defineProperty(document, 'scrollingElement', { configurable: true, value: document.documentElement });
  try {
    document.dispatchEvent(new Event('scroll'));
    expect(document.documentElement.classList.contains(active)).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(document.documentElement.classList.contains(active)).toBe(false);
  } finally {
    Reflect.deleteProperty(document, 'scrollingElement');
  }
});

test('Gecko keeps the scrollbar visible under the pointer and while it is dragged out of the gutter', () => {
  vi.useFakeTimers();
  const scroller = document.body.appendChild(document.createElement('div'));
  scroller.style.overflowY = 'auto';
  Object.defineProperties(scroller, {
    clientWidth: { value: 192 },
    clientHeight: { value: 200 },
    scrollWidth: { value: 192 },
    scrollHeight: { value: 500 }
  });
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 200));

  const pointer = (type: string, clientX: number, buttons = 0, clientY = 40) =>
    scroller.dispatchEvent(new MouseEvent(type, { clientX, clientY, buttons }));

  pointer('pointermove', 100);
  expect(scroller.classList.contains('scrollbar--engaged')).toBe(false);
  pointer('pointermove', 196, 0, 180);
  expect(scroller.classList.contains('scrollbar--engaged')).toBe(false);
  pointer('pointermove', 196);
  expect(scroller.classList.contains('scrollbar--engaged')).toBe(true);

  scroller.scrollTop = 300;
  scroller.dispatchEvent(new Event('scroll'));
  expect(scroller.classList.contains('scrollbar--engaged')).toBe(false);
  vi.advanceTimersByTime(1000);
  expect(scroller.classList.contains(active)).toBe(false);
  pointer('pointermove', 196, 0, 180);
  expect(scroller.classList.contains('scrollbar--engaged')).toBe(true);

  pointer('pointerdown', 196, 1, 180);
  pointer('pointermove', 100, 1);
  expect(scroller.classList.contains('scrollbar--engaged')).toBe(true);
  pointer('pointerup', 100);
  expect(scroller.classList.contains('scrollbar--engaged')).toBe(false);
});

test.each(['ltr', 'rtl'])('Gecko uses the horizontal thumb position after scrolling (%s)', (direction) => {
  const scroller = document.body.appendChild(document.createElement('div'));
  scroller.style.overflowX = 'auto';
  scroller.style.direction = direction;
  Object.defineProperties(scroller, {
    clientWidth: { value: 200 },
    clientHeight: { value: 192 },
    scrollWidth: { value: 500 },
    scrollHeight: { value: 192 }
  });
  scroller.scrollLeft = direction === 'rtl' ? -120 : 180;
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 200, 200));

  const move = (clientX: number) => scroller.dispatchEvent(new MouseEvent('pointermove', { clientX, clientY: 216 }));
  move(25);
  expect(scroller.classList.contains('scrollbar--engaged')).toBe(false);
  move(120);
  expect(scroller.classList.contains('scrollbar--engaged')).toBe(true);
  move(200);
  expect(scroller.classList.contains('scrollbar--engaged')).toBe(false);
});
