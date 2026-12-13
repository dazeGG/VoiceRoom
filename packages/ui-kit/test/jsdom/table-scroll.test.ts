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

test('the plain variant is transparent and the default is not', () => {
  const style = document.createElement('style');
  style.textContent = scrollCss;
  document.head.append(style);
  try {
    render(TableScroll, { props: { label: 'Plain', variant: 'plain' }, slots: { default: '<table></table>' } });
    render(TableScroll, { props: { label: 'Card' }, slots: { default: '<table></table>' } });
    const plain = screen.getByRole('region', { name: 'Plain' });
    expect(plain.classList.contains('ui-table-scroll--plain')).toBe(true);
    expect(getComputedStyle(plain).backgroundColor).toBe('rgba(0, 0, 0, 0)');
    expect(screen.getByRole('region', { name: 'Card' }).classList.contains('ui-table-scroll--plain')).toBe(false);
  } finally {
    style.remove();
  }
});
