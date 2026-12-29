import { render } from '@testing-library/vue';
import { expect, test, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { keyboardPanelHeight, useVisualViewport } from '@/shared/chat/use-visual-viewport';
import { voicePeaks } from '@/shared/chat/voice-peaks';

test('marks the page while the keyboard covers it and clears the mark after', () => {
  const viewport = Object.assign(new EventTarget(), { height: window.innerHeight, offsetTop: 0, scale: 1 });
  vi.stubGlobal('visualViewport', viewport);
  const Host = defineComponent({
    setup() {
      useVisualViewport(() => true);
      return () => h('textarea');
    }
  });
  const view = render(Host);
  const field = view.container.querySelector('textarea');
  field?.focus();
  viewport.height = window.innerHeight - 300;
  viewport.dispatchEvent(new Event('resize'));
  const root = document.documentElement;
  expect(root.classList.contains('keyboard--open')).toBe(true);
  expect(root.style.getPropertyValue('--vr-visual-height')).toBe(`${window.innerHeight - 300}px`);
  expect(keyboardPanelHeight()).toBe(300);
  viewport.height = window.innerHeight;
  viewport.dispatchEvent(new Event('resize'));
  expect(root.classList.contains('keyboard--open')).toBe(false);
  view.unmount();
});

test('a waveform has 48 whole bars scaled to the loudest moment', () => {
  const peaks = voicePeaks([0.1, 0.4, 0.2]);
  expect(peaks).toHaveLength(48);
  expect(Math.max(...peaks)).toBe(100);
  expect(peaks.every((peak) => Number.isInteger(peak) && peak >= 0)).toBe(true);
  expect(voicePeaks([])).toHaveLength(48);
});
