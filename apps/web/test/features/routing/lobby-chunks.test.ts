import { beforeEach, expect, test, vi } from 'vitest';
import { PORTRAIT_PHONE_QUERY } from '@voiceroom/call/portrait-phone-query';
import { stubMatchMedia } from '../../helpers/match-media';

const requested = { lobby: vi.fn(), phone: vi.fn(), offline: false };

beforeEach(() => {
  // A mock factory runs once per registry: register them anew to count each test's downloads.
  vi.resetModules();
  requested.lobby = vi.fn();
  requested.phone = vi.fn();
  requested.offline = false;
  vi.doMock('@/features/home/LobbyPage.vue', () => {
    requested.lobby();
    return { default: {} };
  });
  vi.doMock('@/features/home/components/phone/PhoneHome.vue', () => {
    requested.phone();
    if (requested.offline) throw new Error('Failed to fetch dynamically imported module');
    return { default: {} };
  });
});

async function loadLobby(matches: string[]) {
  stubMatchMedia(matches);
  const { loadLobbyPage } = await import('@/features/home/load-lobby');
  await loadLobbyPage();
  await vi.dynamicImportSettled();
}

test('a desktop downloads the lobby without the phone lists', async () => {
  await loadLobby([]);
  expect(requested.lobby).toHaveBeenCalledOnce();
  expect(requested.phone).not.toHaveBeenCalled();
});

test('a portrait phone asks for its lists together with the lobby', async () => {
  await loadLobby([PORTRAIT_PHONE_QUERY]);
  expect(requested.lobby).toHaveBeenCalledOnce();
  expect(requested.phone).toHaveBeenCalledOnce();
});

test('a failed download of the phone lists does not fail the lobby', async () => {
  requested.offline = true;
  // An unhandled rejection would fail the run.
  await loadLobby([PORTRAIT_PHONE_QUERY]);
  expect(requested.phone).toHaveBeenCalledOnce();
});
