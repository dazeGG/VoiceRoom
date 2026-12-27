import { render, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { Badge, Button, WaveformBars } from '@voiceroom/ui-kit/components';
import badgeCss from '../../src/styles/components/_badge.scss?inline';
import buttonCss from '../../src/styles/components/_button.scss?inline';
import waveformCss from '../../src/styles/components/_waveform.scss?inline';

function withCss(css: string): HTMLStyleElement {
  const style = document.createElement('style');
  style.textContent = css;
  document.head.append(style);
  return style;
}

afterEach(() => {
  document.head.querySelectorAll('style').forEach((style) => style.remove());
  vi.unstubAllGlobals();
});

const bars = (container: Element) => [...container.querySelectorAll<HTMLElement>('.ui-waveform__bar')];
const first = (elements: HTMLElement[]) => {
  const [element] = elements;
  if (!element) throw new Error('no bar');
  return element;
};

test('filling bars share the whole width and still mark the played share', () => {
  withCss(waveformCss);
  const view = render(WaveformBars, { props: { fill: true, peaks: [10, 50, 90, 40], progress: 0.5 } });
  const wave = view.container.querySelector('.ui-waveform');
  if (!wave) throw new Error('no waveform');
  expect(getComputedStyle(wave).width).toBe('100%');
  expect(getComputedStyle(first(bars(view.container))).flexGrow).toBe('1');
  expect(view.container.querySelectorAll('.ui-waveform__bar--played')).toHaveLength(2);
});

test('a live recording keeps the newest bar at the end and marks nothing as played', () => {
  withCss(waveformCss);
  const view = render(WaveformBars, { props: { live: true, peaks: [10, 50], progress: 1 } });
  const wave = view.container.querySelector('.ui-waveform');
  if (!wave) throw new Error('no waveform');
  expect(getComputedStyle(wave).justifyContent).toBe('flex-end');
  expect(getComputedStyle(first(bars(view.container))).background).toContain('var(--vr-text)');
  expect(view.container.querySelectorAll('.ui-waveform__bar--played')).toHaveLength(0);
});

test('the extra small button is 20 high, monospace, and works from the keyboard', async () => {
  withCss(buttonCss);
  const onClick = vi.fn();
  render(Button, { props: { size: 'xxs' }, attrs: { onClick, 'aria-label': 'Скорость 1×' }, slots: { default: '1×' } });
  const button = screen.getByRole('button', { name: 'Скорость 1×' });
  expect(getComputedStyle(button).height).toBe('var(--size-20)');
  expect(getComputedStyle(button).font).toContain('var(--font-mono)');
  await userEvent.tab();
  await userEvent.keyboard('{Enter}');
  expect(onClick).toHaveBeenCalledOnce();
});

test('the extra small dot is 6 across and named when it says something', () => {
  withCss(badgeCss);
  render(Badge, { props: { variant: 'dot', size: 'xs', label: 'Не прослушано' } });
  const dot = screen.getByRole('img', { name: 'Не прослушано' });
  expect(getComputedStyle(dot).width).toBe('var(--space-6)');
});

test('filling bars that do not fit merge with their neighbours, keeping the loudest', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly report: (entries: { contentRect: { width: number } }[]) => void) {}
      observe(): void {
        this.report([{ contentRect: { width: 8 } }]);
      }
      disconnect(): void {}
    }
  );
  const view = render(WaveformBars, { props: { fill: true, peaks: [10, 80, 30, 20], progress: 0.5 } });
  await vi.waitFor(() => expect(bars(view.container)).toHaveLength(2));
  expect(bars(view.container).map((bar) => bar.style.height)).toEqual(['80%', '30%']);
  expect(view.container.querySelectorAll('.ui-waveform__bar--played')).toHaveLength(1);
});
