import {
  DESKTOP_ACTIVATION_RETRY_STATUS,
  DESKTOP_ACTIVATION_SESSION_MS,
  type DesktopActivation
} from '@voiceroom/shared/contracts/desktop-telemetry';

declare global {
  interface Window {
    voiceRoomDesktopStatistics?: DesktopStatisticsBridge;
  }
}

type DesktopStatisticsBridge = {
  /** Returns the first pending installation ID only while sharing is enabled. */
  pendingActivation: () => Promise<string | null>;
  completeActivation: (installationId: string) => Promise<void>;
};

let pending: AbortController | undefined;

export function stopDesktopActivation(): void {
  pending?.abort();
  pending = undefined;
}

export function startDesktopActivation(): void {
  stopDesktopActivation();
  const bridge = typeof window === 'undefined' ? undefined : window.voiceRoomDesktopStatistics;
  if (!bridge) return;

  const controller = new AbortController();
  pending = controller;
  const { signal } = controller;
  const deadline = Date.now() + DESKTOP_ACTIVATION_SESSION_MS;
  let installationId: string | undefined;
  let delay = 1_000;

  async function send() {
    if (signal.aborted || Date.now() >= deadline || !bridge) return;
    const id = await bridge.pendingActivation();
    if (!id || signal.aborted || Date.now() >= deadline || (installationId && id !== installationId)) return;
    installationId = id;
    const body: DesktopActivation = { installationId: id };
    const response = await fetch('/api/metrics/desktop/activation', {
      method: 'POST',
      credentials: 'same-origin',
      priority: 'low',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal
    }).catch(() => undefined);
    if (signal.aborted) return;
    if (response?.ok) {
      await bridge.completeActivation(id);
      return;
    }
    if (response && response.status !== 429 && response.status !== DESKTOP_ACTIVATION_RETRY_STATUS) return;
    const retryAfter = Number(response?.headers.get('Retry-After')) * 1000;
    const wait = Number.isFinite(retryAfter) ? Math.max(delay, retryAfter) : delay;
    if (Date.now() + wait >= deadline) return;
    delay = Math.min(delay * 2, 30_000);
    setTimeout(run, wait);
  }

  function run(): void {
    void send().catch(() => {});
  }
  run();
}
