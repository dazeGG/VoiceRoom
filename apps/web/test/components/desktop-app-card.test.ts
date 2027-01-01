import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import DesktopAppCard from '@/features/home/components/DesktopAppCard.vue';
import SidebarDownload from '@/features/home/components/SidebarDownload.vue';
import { stubFetch } from '../fixtures/fetch';
import { renderWithApp } from '../helpers/render';

const COMMAND = 'sudo xattr -rd com.apple.quarantine /Applications/VoiceRoom.app';
const WINDOWS_NOTE =
  'Приложение не подписано. Если Windows покажет предупреждение, нажмите «Подробнее» → «Выполнить в любом случае».';
const LINUX_FALLBACK = 'На Linux VoiceRoom работает в браузере.';
const RELEASE = {
  ok: true,
  version: '1.2.3',
  htmlUrl: '',
  assets: { 'win-x64': null, 'mac-arm64': null, 'mac-x64': null }
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function onWindows(): void {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
}

function onLinux(userAgent = 'Mozilla/5.0 (X11; Linux x86_64)'): void {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Linux x86_64');
}

test('a Linux browser uses the browser fallback when the Linux asset is omitted or null', async () => {
  onLinux();
  stubFetch({ '/api/desktop/latest': { body: RELEASE } });
  const { unmount } = await renderWithApp(DesktopAppCard);
  expect(await screen.findByText(LINUX_FALLBACK)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Linux/ })).toBeNull();
  expect(screen.getByRole('button', { name: /Windows.*v1\.2\.3/ })).toBeTruthy();
  unmount();

  stubFetch({ '/api/desktop/latest': { body: { ...RELEASE, assets: { ...RELEASE.assets, 'linux-x64': null } } } });
  await renderWithApp(DesktopAppCard);
  expect(await screen.findByText(LINUX_FALLBACK)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Linux/ })).toBeNull();
});

test('the Linux build shows its install command and downloads the published asset', async () => {
  onLinux();
  const asset = { url: 'https://dl.voiceroom.ru/linux/VoiceRoom-1.2.3-linux-x64.AppImage', size: 1024 * 1024 };
  stubFetch({ '/api/desktop/latest': { body: { ...RELEASE, assets: { ...RELEASE.assets, 'linux-x64': asset } } } });
  const downloaded: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloaded.push(this.href);
  });
  await renderWithApp(DesktopAppCard);

  const button = await screen.findByRole('button', { name: /Linux.*\.AppImage.*v1\.2\.3/ });
  expect(button.classList.contains('desktop-card__build--recommended')).toBe(true);
  expect(screen.getByText('chmod +x ./VoiceRoom*.AppImage')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Копировать' })).toBeTruthy();
  expect(screen.queryByText(LINUX_FALLBACK)).toBeNull();
  await userEvent.click(button);
  expect(downloaded).toEqual([asset.url]);
});

test.each(['Mozilla/5.0 (X11; CrOS x86_64 123)', 'Mozilla/5.0 (Linux; Android 15) Mobile'])(
  'a browser with user agent %s has no suggested build',
  async (userAgent) => {
    onLinux(userAgent);
    const { detectDesktopBuildId } = await import('@/platform/desktop-builds');
    expect(detectDesktopBuildId()).toBeNull();
  }
);

test.each([false, true])('the sidebar offers Linux according to the release on open (%s)', async (published) => {
  onLinux();
  const asset = { url: 'https://dl.voiceroom.ru/linux/VoiceRoom-1.2.3-linux-x64.AppImage', size: 1 };
  const assets = published ? { ...RELEASE.assets, 'linux-x64': asset } : RELEASE.assets;
  const { fetchMock } = stubFetch({ '/api/desktop/latest': { body: { ...RELEASE, assets } } });
  await renderWithApp(SidebarDownload);
  expect(fetchMock).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole('button', { name: 'Скачать приложение' }));
  if (published) {
    expect(await screen.findByRole('menuitem', { name: 'Linux · 64-bit' })).toBeTruthy();
    expect(screen.queryByText(LINUX_FALLBACK)).toBeNull();
  } else {
    expect(await screen.findByText(LINUX_FALLBACK)).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Linux · 64-bit' })).toBeNull();
  }
});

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
