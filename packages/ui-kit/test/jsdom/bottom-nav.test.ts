import { render, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { h } from 'vue';
import { BottomNav, BottomNavItem, WaveformBars } from '@voiceroom/ui-kit/components';

test('a labelled navigation marks the current item and reports presses', async () => {
  const onRooms = vi.fn();
  render(BottomNav, {
    props: { label: 'Разделы' },
    slots: {
      default: () => [
        h(BottomNavItem, { label: 'Чаты', current: true, badge: 120, badgeLabel: '120 непрочитанных' }),
        h(BottomNavItem, { label: 'Комнаты', badge: 0, onClick: onRooms })
      ]
    }
  });
  expect(screen.getByRole('navigation', { name: 'Разделы' })).toBeTruthy();
  const chats = screen.getByRole('button', { name: /Чаты/ });
  expect(chats.getAttribute('aria-current')).toBe('page');
  expect(screen.getByRole('img', { name: '120 непрочитанных' }).textContent).toBe('99+');
  const rooms = screen.getByRole('button', { name: 'Комнаты' });
  expect(rooms.getAttribute('aria-current')).toBeNull();
  await userEvent.click(rooms);
  expect(onRooms).toHaveBeenCalledOnce();
});

test('a waveform is hidden from screen readers and marks the played share', () => {
  const { container } = render(WaveformBars, { props: { peaks: [10, 50, 100, 140], progress: 0.5 } });
  const wave = container.firstElementChild;
  expect(wave?.getAttribute('aria-hidden')).toBe('true');
  const bars = [...(wave?.querySelectorAll<HTMLElement>('.ui-waveform__bar') ?? [])];
  expect(bars.map((bar) => bar.style.height)).toEqual(['10%', '50%', '100%', '100%']);
  expect(bars.filter((bar) => bar.classList.contains('ui-waveform__bar--played'))).toHaveLength(2);
});
