import { defineStore } from 'pinia';
import { ref } from 'vue';
import { normalizeLocale, resolveLocale, type AppLocale } from '@voiceroom/shared/localization';

import { loadLocaleMessages } from './runtime.ts';

const DESKTOP_LOCALE_TIMEOUT_MS = 1_000;

async function initialDesktopLocale(read: () => Promise<unknown>): Promise<AppLocale | null> {
  let timeout: number | undefined;
  try {
    const limit = new Promise<undefined>((resolve) => {
      timeout = window.setTimeout(resolve, DESKTOP_LOCALE_TIMEOUT_MS);
    });
    return normalizeLocale(await Promise.race([read(), limit]));
  } catch {
    return null;
  } finally {
    window.clearTimeout(timeout);
  }
}

export const LOCALE_STORAGE_KEY = 'voiceroom.locale';

export const useLocaleStore = defineStore('locale', () => {
  const current = ref<AppLocale>('ru');
  const saveFailed = ref(false);
  const ready = ref(false);
  let dispose: (() => void) | null = null;
  let selectionVersion = 0;
  let pushedVersion = 0;
  let localeVersion = 0;

  async function apply(locale: AppLocale): Promise<boolean> {
    const version = ++localeVersion;
    await loadLocaleMessages(locale);
    if (version !== localeVersion) return false;
    current.value = locale;
    if (typeof document !== 'undefined') document.documentElement.lang = locale;
    return true;
  }

  function browserLocale(): AppLocale {
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(LOCALE_STORAGE_KEY);
    } catch {
      // A blocked store must not prevent the application from starting.
    }
    const locale = resolveLocale(typeof navigator === 'undefined' ? [] : navigator.languages, stored);
    if (!normalizeLocale(stored)) {
      try {
        localStorage.setItem(LOCALE_STORAGE_KEY, locale);
      } catch {
        /* Keep the detected session choice. */
      }
    }
    return locale;
  }

  async function init(): Promise<void> {
    stop();
    const bridge = typeof window === 'undefined' ? undefined : window.voiceRoomLocale;
    try {
      if (bridge) {
        let pushed: Promise<boolean> | undefined;
        dispose = bridge.subscribe((value) => {
          const locale = normalizeLocale(value);
          if (!locale) return;
          pushedVersion += 1;
          pushed = apply(locale).catch(() => false);
        });
        const locale = await initialDesktopLocale(() => bridge.get());
        if (!pushed) await apply(locale ?? browserLocale());
        // A newer push can arrive while the first catalogue is downloading.
        let pending: Promise<boolean> | undefined;
        while (pending !== pushed) {
          pending = pushed;
          await pending;
        }
      } else {
        const onStorage = (event: StorageEvent): void => {
          if (event.key === LOCALE_STORAGE_KEY) void apply(browserLocale()).catch(() => {});
        };
        if (typeof window !== 'undefined') {
          window.addEventListener('storage', onStorage);
          dispose = () => window.removeEventListener('storage', onStorage);
        }
        await apply(browserLocale());
      }
    } catch {
      // The bundled Russian messages keep startup usable after a failed download.
    }
    ready.value = true;
  }

  async function select(locale: AppLocale): Promise<void> {
    const version = ++selectionVersion;
    localeVersion += 1;
    saveFailed.value = false;
    const bridge = typeof window === 'undefined' ? undefined : window.voiceRoomLocale;
    if (bridge) {
      const beforePush = pushedVersion;
      try {
        const saved = normalizeLocale(await bridge.set(locale));
        if (!saved) throw new Error('Invalid desktop language');
        if (version === selectionVersion && pushedVersion === beforePush) await apply(saved);
      } catch {
        if (version === selectionVersion) saveFailed.value = true;
      }
      return;
    }
    try {
      if (!(await apply(locale)) || version !== selectionVersion) return;
      localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      if (version === selectionVersion) saveFailed.value = true;
    }
  }

  function stop(): void {
    localeVersion += 1;
    selectionVersion += 1;
    dispose?.();
    dispose = null;
  }

  return { current, ready, saveFailed, init, select, stop };
});
