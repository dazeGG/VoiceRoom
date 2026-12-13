import { render, screen, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test } from 'vitest';
import { h } from 'vue';
import { Avatar, HatHint } from '@voiceroom/ui-kit/components';
import { stubMatchMedia } from '../../../../apps/web/test/helpers/match-media';
import { stubOverlayDom } from '../../../../apps/web/test/helpers/overlay-dom';

beforeEach(() => {
  stubOverlayDom();
  stubMatchMedia();
});

function renderHint(props: Record<string, unknown> = {}, onAction?: () => void) {
  render(HatHint, {
    props: {
      hat: 'antlers',
      label: 'Рожки с гирляндой',
      rule: 'За 10 часов в голосе',
      actionLabel: 'Выбрать свою шапку',
      ...(onAction ? { onAction } : {}),
      ...props
    },
    slots: {
      default: ({ motion }: { motion: 'still' | 'loop' }) =>
        h(Avatar, { name: 'Аня', hat: 'antlers', hatMotion: motion, class: 'probe' })
    }
  });
  return screen.getByRole('img', { name: 'Рожки с гирляндой' });
}

const hatLayer = () => document.querySelector('.ui-avatar-hat');

test('focusing the avatar opens the hat name, the rule and the link, and the earned hat starts its loop', async () => {
  const trigger = renderHint();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(hatLayer()?.classList.contains('ui-avatar-hat--loop')).toBe(false);

  await userEvent.tab();
  expect(document.activeElement).toBe(trigger);
  const card = await screen.findByRole('dialog', { name: 'Рожки с гирляндой' });
  expect(card.textContent).toContain('За 10 часов в голосе');
  expect(screen.getByRole('button', { name: 'Выбрать свою шапку' })).toBeTruthy();
  expect(hatLayer()?.classList.contains('ui-avatar-hat--loop')).toBe(true);

  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(hatLayer()?.classList.contains('ui-avatar-hat--loop')).toBe(false);
});

test('the link fires action and closes the card', async () => {
  let acted = 0;
  const trigger = renderHint({}, () => (acted += 1));
  await userEvent.hover(trigger);
  await userEvent.click(await screen.findByRole('button', { name: 'Выбрать свою шапку' }));
  expect(acted).toBe(1);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('still keeps the loop off and no link is drawn without a label', async () => {
  const trigger = renderHint({ still: true, actionLabel: undefined });
  await userEvent.hover(trigger);
  await screen.findByRole('dialog', { name: 'Рожки с гирляндой' });
  expect(hatLayer()?.classList.contains('ui-avatar-hat--loop')).toBe(false);
  expect(screen.queryByRole('button')).toBeNull();
});

test('a free hat has no loop to play while the card is open', async () => {
  const trigger = renderHint({ hat: 'santa' });
  await userEvent.hover(trigger);
  await screen.findByRole('dialog');
  expect(hatLayer()?.classList.contains('ui-avatar-hat--loop')).toBe(false);
});

test('the avatar is a hint, not a popover trigger, and leaving it dismisses the card', async () => {
  const trigger = renderHint();
  expect(trigger.getAttribute('aria-haspopup')).toBeNull();
  expect(trigger.getAttribute('aria-expanded')).toBeNull();
  await userEvent.hover(trigger);
  await screen.findByRole('dialog');
  await userEvent.unhover(trigger);
  await userEvent.pointer({ target: document.body, coords: { clientX: 100, clientY: 100 } });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('without a hat, a label or when disabled the avatar is drawn bare', () => {
  for (const props of [{ hat: null }, { label: '' }, { disabled: true }]) {
    const view = render(HatHint, {
      props: { hat: 'santa', label: 'Красная', rule: 'Бесплатная', ...props },
      slots: { default: () => h(Avatar, { name: 'Аня', hat: 'santa' }) }
    });
    expect(view.container.querySelector('.ui-avatar')).toBeTruthy();
    expect(view.container.querySelector('.ui-hat-hint')).toBeNull();
    view.unmount();
  }
});
