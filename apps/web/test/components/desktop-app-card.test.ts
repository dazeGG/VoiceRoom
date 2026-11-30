import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import DesktopAppCard from '@/features/home/components/DesktopAppCard.vue';
import { stubFetch } from '../fixtures/fetch';
import { renderWithApp } from '../helpers/render';

const COMMAND = 'sudo xattr -rd com.apple.quarantine /Applications/VoiceRoom.app';
const WINDOWS_NOTE =
  'Приложение не подписано. Если Windows покажет предупреждение, нажмите «Подробнее» → «Выполнить в любом случае».';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function onWindows(): void {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
}

test('on Windows the install note is plain text without the macOS command', async () => {
  onWindows();
  stubFetch({});
  await renderWithApp(DesktopAppCard);

  expect(await screen.findByText(WINDOWS_NOTE)).toBeTruthy();
  expect(screen.queryByText(COMMAND)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Копировать' })).toBeNull();
});

test('choosing a macOS build shows the Terminal command, and Windows hides it again', async () => {
  onWindows();
  stubFetch({});
  vi.stubGlobal('open', vi.fn());
  await renderWithApp(DesktopAppCard);
  await screen.findByText(WINDOWS_NOTE);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });

  await user.click(screen.getByRole('button', { name: /macOS · Intel/ }));
  expect(screen.getByText('Приложение не подписано. После установки один раз выполните в Терминале:')).toBeTruthy();
  expect(screen.getByText(COMMAND)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Копировать' })).toBeTruthy();
  expect(screen.queryByText(WINDOWS_NOTE)).toBeNull();

  // A second click is ignored while the first download is starting.
  vi.advanceTimersByTime(1500);
  await user.click(screen.getByRole('button', { name: /Windows · 64-bit/ }));
  expect(screen.getByText(WINDOWS_NOTE)).toBeTruthy();
  expect(screen.queryByText(COMMAND)).toBeNull();
});
