import { fireEvent, render, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { ParticipantTile } from '@voiceroom/call/views';
import { stubMatchMedia } from '../../../../apps/web/test/helpers/match-media';
import { stubOverlayDom } from '../../../../apps/web/test/helpers/overlay-dom';

test('a disconnected participant presents a placeholder until active media and actions return', async () => {
  const view = render(ParticipantTile, {
    props: {
      participant: {
        id: 'friend',
        name: 'Аня',
        isLocal: false,
        speaking: true,
        muted: true,
        deafened: true,
        screen: true,
        cameraStream: null,
        statusLabel: 'Говорит'
      },
      avatar: { initials: 'А', src: null, background: 'var(--avatar-blue-bg)', foreground: 'var(--avatar-blue-ink)' },
      state: 'reconnecting',
      viewing: false,
      mirrored: false,
      screenRequesting: false
    }
  });
  const heading = screen.getByRole('heading', { name: 'Аня' });
  expect(screen.getByRole('status').textContent).toBe('Подключаемся…');
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByText('Говорит')).toBeNull();
  expect(screen.queryByTitle('Микрофон выключен')).toBeNull();
  expect(screen.queryByTitle('Звук выключен')).toBeNull();
  expect(view.container.firstElementChild?.classList.contains('participant--speaking')).toBe(false);

  await view.rerender({ state: 'absent' });
  expect(screen.getByRole('status').textContent).toBe('Не в звонке');
  expect(screen.getByRole('heading', { name: 'Аня' })).toBe(heading);

  await view.rerender({ state: 'connected' });
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.getByText('Говорит')).toBeTruthy();
  expect(screen.getByTitle('Микрофон выключен')).toBeTruthy();
  expect(screen.getByTitle('Звук выключен')).toBeTruthy();
  expect(view.container.firstElementChild?.classList.contains('participant--speaking')).toBe(true);
  await view.rerender({ staticTile: true });
  expect(screen.getAllByRole('button')).toHaveLength(1);
  await userEvent.click(screen.getByRole('button', { name: 'Смотреть экран' }));
  expect(view.emitted('watchScreen')).toEqual([[]]);
});

test('a static tile opens an opted-in context menu without activating', async () => {
  const view = render(ParticipantTile, {
    props: {
      participant: {
        id: 'friend',
        name: 'Аня',
        isLocal: false,
        speaking: false,
        muted: false,
        deafened: false,
        screen: false,
        cameraStream: null,
        statusLabel: ''
      },
      avatar: { initials: 'А', src: null, background: 'var(--avatar-blue-bg)', foreground: 'var(--avatar-blue-ink)' },
      viewing: false,
      mirrored: false,
      screenRequesting: false,
      staticTile: true
    }
  });
  const tile = view.container.firstElementChild;
  if (!(tile instanceof HTMLElement)) throw new Error('Participant tile is missing');

  const unhandled = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  await fireEvent(tile, unhandled);
  expect(unhandled.defaultPrevented).toBe(false);
  expect(view.emitted('contextMenu')).toBeUndefined();

  await view.rerender({ contextMenu: true });
  const pointer = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 21, clientY: 33 });
  await fireEvent(tile, pointer);
  expect(pointer.defaultPrevented).toBe(true);

  vi.spyOn(tile, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 60, 100, 120));
  for (const shortcut of [{ key: 'ContextMenu' }, { key: 'F10', shiftKey: true }]) {
    const keyboard = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...shortcut });
    await fireEvent(tile, keyboard);
    expect(keyboard.defaultPrevented).toBe(true);
  }
  expect(view.emitted('contextMenu')).toEqual([
    [21, 33, tile],
    [90, 120, tile],
    [90, 120, tile]
  ]);
  await userEvent.click(tile);
  await fireEvent.keyDown(tile, { key: 'Enter' });
  expect(view.emitted('activate')).toBeUndefined();
});

const hatProps = {
  participant: {
    id: 'friend',
    name: 'Аня',
    isLocal: false,
    speaking: false,
    muted: false,
    deafened: false,
    screen: false,
    cameraStream: null,
    statusLabel: '',
    hat: 'antlers' as const
  },
  avatar: { initials: 'А', src: null, background: 'var(--avatar-blue-bg)', foreground: 'var(--avatar-blue-ink)' },
  viewing: false,
  mirrored: false,
  screenRequesting: false
};
const hatLayer = (container: Element) => container.querySelector('.ui-avatar-hat');

test('the hat drops only on the tile of someone who just joined, and an earned hat loops otherwise', async () => {
  const view = render(ParticipantTile, {
    props: { ...hatProps, participant: { ...hatProps.participant, hatDrop: true } }
  });
  expect(hatLayer(view.container)?.classList.contains('ui-avatar-hat--putOn')).toBe(true);

  const resting = render(ParticipantTile, { props: hatProps });
  expect(hatLayer(resting.container)?.classList.contains('ui-avatar-hat--loop')).toBe(true);
});

test('hovering someone else’s hat opens its card and the link reaches the app while the hat keeps looping', async () => {
  stubOverlayDom();
  stubMatchMedia();
  const view = render(ParticipantTile, {
    props: {
      ...hatProps,
      hatHint: { label: 'Рожки с гирляндой', rule: 'За 10 часов в голосе', actionLabel: 'Выбрать свою шапку' }
    }
  });
  const trigger = view.container.querySelector('.ui-hat-hint');
  if (!trigger) throw new Error('the hat hint trigger is missing');
  await userEvent.hover(trigger);
  const card = await screen.findByRole('dialog', { name: 'Рожки с гирляндой' });
  expect(card.textContent).toContain('За 10 часов в голосе');
  expect(hatLayer(view.container)?.classList.contains('ui-avatar-hat--loop')).toBe(true);
  await userEvent.click(screen.getByRole('button', { name: 'Выбрать свою шапку' }));
  expect(view.emitted('hatAction')).toEqual([[]]);
});

test('a tile without a hint draws no hint wrapper', () => {
  const view = render(ParticipantTile, { props: hatProps });
  expect(view.container.querySelector('.ui-hat-hint')).toBeNull();
});

test('a tile draws the participant’s hat, or what the viewer sees in its place, and offers the try-on slot', () => {
  const view = render(ParticipantTile, {
    props: {
      participant: {
        id: 'me',
        name: 'Гоша',
        isLocal: true,
        speaking: false,
        muted: false,
        deafened: false,
        screen: false,
        cameraStream: null,
        statusLabel: '',
        hat: 'knit'
      },
      avatar: { initials: 'Г', src: null, background: 'var(--avatar-blue-bg)', foreground: 'var(--avatar-blue-ink)' },
      viewing: false,
      mirrored: false,
      screenRequesting: false
    },
    slots: { tryon: '<button type="button">Примерить шапку</button>' }
  });
  const hat = () => view.container.querySelector('.ui-avatar-hat')?.getAttribute('data-hat');

  expect(hat()).toBe('knit');
  expect(screen.getByRole('button', { name: 'Примерить шапку' })).toBeTruthy();
  return view.rerender({ hatView: 'ghost' }).then(async () => {
    expect(hat()).toBe('ghost');
    await view.rerender({ hatView: null });
    expect(hat()).toBe('knit');
  });
});
