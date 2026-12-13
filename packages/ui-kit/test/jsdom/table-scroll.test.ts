import { render, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import { TableScroll } from '@voiceroom/ui-kit/components';
import scrollCss from '../../src/styles/components/_table-scroll.scss?inline';

test('a labelled table scroll region is reachable by Tab and preserves semantic table headers', async () => {
  const style = document.createElement('style');
  style.textContent = scrollCss;
  document.head.append(style);
  try {
    render(TableScroll, {
      props: { label: 'Weekly activity' },
      slots: { default: '<table><thead><tr><th scope="col">Week</th></tr></thead></table>' }
    });
    const region = screen.getByRole('region', { name: 'Weekly activity' });
    expect(getComputedStyle(region).overflow).toBe('auto');
    expect(within(region).getByRole('columnheader', { name: 'Week' })).toBeTruthy();
    await userEvent.tab();
    expect(document.activeElement).toBe(region);
  } finally {
    style.remove();
  }
});
