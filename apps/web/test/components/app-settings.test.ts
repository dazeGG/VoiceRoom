import { screen } from '@testing-library/vue';
import { afterEach, expect, test, vi } from 'vitest';
import AppSettings from '@/features/home/components/settings/AppSettings.vue';
import { renderWithApp } from '../helpers/render';

afterEach(() => vi.unstubAllGlobals());

test('the application settings keep desktop build information out of the page', async () => {
  vi.stubGlobal('voiceRoomDesktop', { isDesktop: true, version: '1.8.0', buildHash: '41c913b0abcdef' });
  await renderWithApp(AppSettings, {
    props: {
      support: {
        desktopApp: true,
        mac: false,
        globalHotkeys: false,
        autostart: false,
        overlay: false,
        diagnostics: false
      }
    }
  });
  expect(screen.queryByText(/^Сборка /)).toBeNull();
});
