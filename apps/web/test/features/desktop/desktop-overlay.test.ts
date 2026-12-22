import { test, onTestFinished, vi } from 'vitest';
import assert from 'node:assert/strict';

import { mistyped } from '../../helpers/mistyped.ts';

async function loadService(bridge: unknown) {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: bridge === undefined ? {} : { voiceRoomDesktopOverlay: bridge },
    writable: true
  });
  const originalWarn = console.warn;
  console.warn = () => {};
  onTestFinished(() => {
    console.warn = originalWarn;
  });
  vi.resetModules();
  return import('../../../src/platform/desktop-overlay.ts');
}

test('desktop overlay service is unavailable without the shell bridge', async () => {
  const service = await loadService(undefined);
  assert.equal(service.desktopOverlayAvailable(), false);
  assert.equal(await service.readDesktopOverlaySettings(), null);
  assert.equal(await service.updateDesktopOverlaySettings({ enabled: false }), null);
});

test('desktop overlay service normalizes settings and sends a typed patch', async () => {
  const calls: unknown[] = [];
  const service = await loadService({
    getSettings: async () => ({
      allowedExecutables: ['mygame.exe', 3, ''],
      anchor: 'bottom-right',
      avatarSize: 'large',
      clickThrough: false,
      enabled: 1,
      opacity: 0.5
    }),
    setSettings: async (patch: unknown) => {
      calls.push(patch);
      return { anchor: 'nope', enabled: false, showNames: false };
    },
    setSnapshot: async () => ({})
  });

  assert.equal(service.desktopOverlayAvailable(), true);
  assert.deepEqual(await service.readDesktopOverlaySettings(), {
    anchor: 'bottom-right',
    avatarSize: 'large',
    enabled: true,
    showNames: true,
    allowedExecutables: ['mygame.exe']
  });
  assert.deepEqual(
    await service.updateDesktopOverlaySettings(
      mistyped({ anchor: 'top-left', avatarSize: 'huge', enabled: false, opacity: 0.2, showNames: false })
    ),
    {
      anchor: 'top-left',
      avatarSize: 'medium',
      enabled: false,
      showNames: false,
      allowedExecutables: []
    }
  );
  assert.deepEqual(calls, [{ anchor: 'top-left', enabled: false, showNames: false }]);

  await service.updateDesktopOverlaySettings({ avatarSize: 'small' });
  assert.deepEqual(calls.at(-1), { avatarSize: 'small' });
});

test('desktop overlay snapshot carries mute and stream state once per change', async () => {
  const snapshots: unknown[] = [];
  const service = await loadService({
    getSettings: async () => ({}),
    setSettings: async () => ({}),
    setSnapshot: async (snapshot: unknown) => {
      snapshots.push(snapshot);
      return {};
    }
  });
  const participant = {
    id: 'a',
    micMuted: true,
    name: 'Ann',
    outputMuted: false,
    self: false,
    speaking: true,
    streaming: true,
    watching: false
  };

  service.syncDesktopOverlaySnapshot([participant]);
  service.syncDesktopOverlaySnapshot([{ ...participant }]);
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(snapshots, [{ participants: [participant] }]);
});

test('a newer shell reports the name mode, participants, plate darkness and viewers; invalid values are dropped', async () => {
  const service = await loadService({
    getSettings: async () => ({
      allowedExecutables: [],
      anchor: 'top-right',
      avatarSize: 'small',
      enabled: true,
      nameBackground: 62.4,
      nameMode: 'speaking',
      participants: 'speaking',
      showNames: true,
      showViewers: false
    }),
    setSettings: async () => ({ nameBackground: 90, nameMode: 'sometimes', participants: 3, showViewers: 'yes' }),
    setSnapshot: async () => ({})
  });

  assert.deepEqual(await service.readDesktopOverlaySettings(), {
    anchor: 'top-right',
    avatarSize: 'small',
    enabled: true,
    nameBackground: 62,
    nameMode: 'speaking',
    participants: 'speaking',
    showNames: true,
    showViewers: false,
    allowedExecutables: []
  });
  assert.deepEqual(await service.updateDesktopOverlaySettings({ nameMode: 'never' }), {
    anchor: 'top-left',
    avatarSize: 'medium',
    enabled: true,
    showNames: true,
    allowedExecutables: []
  });
});

test('overlay patches carry only valid new keys, with the plate darkness as a whole percent in range', async () => {
  const calls: unknown[] = [];
  const service = await loadService({
    getSettings: async () => ({}),
    setSettings: async (patch: unknown) => {
      calls.push(patch);
      return {};
    },
    setSnapshot: async () => ({})
  });

  await service.updateDesktopOverlaySettings({
    nameMode: 'always',
    participants: 'speaking',
    nameBackground: 62.6,
    showViewers: true
  });
  await service.updateDesktopOverlaySettings(
    mistyped({ nameMode: 'loud', participants: 'nobody', nameBackground: 10, showViewers: 1 })
  );
  await service.updateDesktopOverlaySettings(mistyped({ nameBackground: 81 }));
  await service.updateDesktopOverlaySettings({ nameBackground: 20 });
  await service.updateDesktopOverlaySettings({ nameBackground: 80 });

  assert.deepEqual(calls, [
    { nameMode: 'always', participants: 'speaking', nameBackground: 63, showViewers: true },
    {},
    {},
    { nameBackground: 20 },
    { nameBackground: 80 }
  ]);
});

test('the snapshot says who is watching my share', async () => {
  const snapshots: { participants: { watching: boolean }[] }[] = [];
  const service = await loadService({
    getSettings: async () => ({}),
    setSettings: async () => ({}),
    setSnapshot: async (snapshot: { participants: { watching: boolean }[] }) => {
      snapshots.push(snapshot);
      return {};
    }
  });
  const base = { micMuted: false, outputMuted: false, self: false, speaking: false, streaming: false };

  service.syncDesktopOverlaySnapshot([
    { ...base, id: 'a', name: 'Ann', watching: true },
    { ...base, id: 'b', name: 'Bob', watching: false }
  ]);
  service.syncDesktopOverlaySnapshot([
    { ...base, id: 'a', name: 'Ann', watching: false },
    { ...base, id: 'b', name: 'Bob', watching: false }
  ]);
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(
    snapshots.map((snapshot) => snapshot.participants[0]?.watching),
    [true, false]
  );
});
