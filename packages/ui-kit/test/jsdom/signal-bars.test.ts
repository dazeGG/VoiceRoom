import { render } from '@testing-library/vue';
import { SignalBars, type SignalLevel } from '@voiceroom/ui-kit/components';
import { expect, test } from 'vitest';

test.each<SignalLevel>([0, 1, 2, 3])('signal level %i fills that many of three decorative bars', (level) => {
  const { container } = render(SignalBars, { props: { level } });
  const indicator = container.firstElementChild;
  expect(indicator?.getAttribute('aria-hidden')).toBe('true');
  expect(indicator?.children).toHaveLength(3);
  expect(indicator?.querySelectorAll('.ui-signal-bars__bar--active')).toHaveLength(level);
});
