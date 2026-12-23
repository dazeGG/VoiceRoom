// A scrim button lies over video. On a light stream it is readable only while
// its own dark backing stays, under the pointer as well.

import { render, screen } from '@testing-library/vue';
import { expect, onTestFinished, test } from 'vitest';
import { Button, IconButton } from '@voiceroom/ui-kit/components';
import buttonCss from '../../src/styles/components/_button.scss?inline';
import iconButtonCss from '../../src/styles/components/_icon-button.scss?inline';

// jsdom has no pointer, so a class of the same specificity stands in for :hover.
function hoverWith(css: string): void {
  const style = document.createElement('style');
  style.textContent = css.replaceAll(':hover', '.is-hovered');
  document.head.append(style);
  onTestFinished(() => style.remove());
}

test.each(['default', 'outline'] as const)('a hovered %s scrim icon button keeps its backing', (variant) => {
  hoverWith(iconButtonCss);
  render(IconButton, { props: { label: 'Громкость', tooltip: false, scrim: true, variant } });
  const button = screen.getByRole('button', { name: 'Громкость' });
  button.classList.add('is-hovered');
  expect(getComputedStyle(button).background).toContain('--vr-scrim');
});

test.each(['ghost', 'outline', 'plain'] as const)('a hovered %s scrim button keeps its backing', (variant) => {
  hoverWith(buttonCss);
  render(Button, { props: { scrim: true, variant }, slots: { default: 'Экран' } });
  const button = screen.getByRole('button', { name: 'Экран' });
  button.classList.add('is-hovered');
  expect(getComputedStyle(button).background).toContain('--vr-scrim');
});
