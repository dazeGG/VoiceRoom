import { parseDesktopMemory, parseDesktopStartup } from '@voiceroom/call/engine/desktop-load';
import {
  DESKTOP_PLATFORMS,
  DESKTOP_STARTUP_MARKS,
  type ClientDesktopTelemetry,
  type DesktopStartup
} from '@voiceroom/shared/contracts/desktop-telemetry';
import { isOneOf, isRecord } from '@voiceroom/shared/guards';
import { isAppVisible } from './app-visibility';
import { readDesktopRuntime } from './desktop-system';

const STARTUP_RETRY_MS = 1000;
const STARTUP_TIMEOUT_MS = 10_000;
const MEMORY_SAMPLE_MS = 30 * 60_000;
const STARTUP_SENT_KEY = 'vr-desktop-startup-sent';

type Platform = ClientDesktopTelemetry['platform'];
type ReadLoad = () => Promise<Record<string, unknown> | undefined>;

let started = false;

function report(body: ClientDesktopTelemetry): void {
  void fetch('/api/client-desktop-telemetry', {
    method: 'POST',
    keepalive: true,
    priority: 'low',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  }).catch(() => {});
}

function startupAlreadySent(): boolean {
  try {
    // The main window keeps its page session across web build reloads.
    return sessionStorage.getItem(STARTUP_SENT_KEY) === '1';
  } catch {
    return false;
  }
}

function reportStartup(platform: Platform, read: ReadLoad, startup: DesktopStartup): void {
  if (startupAlreadySent()) return;

  const complete = () => DESKTOP_STARTUP_MARKS.every((mark) => startup[mark] !== undefined);
  const send = () => {
    if (!Object.keys(startup).length) return;
    try {
      sessionStorage.setItem(STARTUP_SENT_KEY, '1');
    } catch {
      // The reporter still runs only once in this document.
    }
    report({ platform, startup });
  };
  if (complete()) {
    send();
    return;
  }

  let pending = false;
  let finished = false;
  const finish = () => {
    finished = true;
    window.clearInterval(retry);
    window.clearTimeout(timeout);
    send();
  };
  const retry = window.setInterval(() => {
    if (pending) return;
    pending = true;
    void read().then((load) => {
      pending = false;
      if (finished) return;
      Object.assign(startup, parseDesktopStartup(load?.startup));
      if (complete()) finish();
    });
  }, STARTUP_RETRY_MS);
  const timeout = window.setTimeout(finish, STARTUP_TIMEOUT_MS);
}

function scheduleMemory(platform: Platform, read: ReadLoad, isCallActive: () => boolean): void {
  const sample = () => {
    const state = isAppVisible() ? 'visible' : 'hidden';
    const inCall = isCallActive();
    void read().then((load) => {
      const memory = parseDesktopMemory(load?.memory);
      if (memory) report({ platform, memory: { ...memory, state, inCall } });
      window.setTimeout(sample, MEMORY_SAMPLE_MS);
    });
  };
  // No visibility listeners or catch-up samples when the window is restored.
  window.setTimeout(sample, MEMORY_SAMPLE_MS);
}

export async function startDesktopTelemetry(isCallActive: () => boolean): Promise<void> {
  const bridge = window.voiceRoomDesktopLoad;
  if (typeof bridge?.read !== 'function' || started) return;
  started = true;

  const read: ReadLoad = async () => {
    try {
      const value = await bridge.read();
      return isRecord(value) ? value : undefined;
    } catch {
      return undefined;
    }
  };
  const load = await read();
  const rawPlatform = window.voiceRoomDesktop?.platform ?? readDesktopRuntime()?.platform;
  const platform = isOneOf(DESKTOP_PLATFORMS, rawPlatform) ? rawPlatform : 'unknown';
  const startup = parseDesktopStartup(load?.startup);
  if (startup) reportStartup(platform, read, startup);
  if (isRecord(load?.memory)) scheduleMemory(platform, read, isCallActive);
}
