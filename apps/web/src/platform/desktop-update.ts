import { isOneOf, isRecord } from '@voiceroom/shared/guards';
import { createLogger, errorContext } from '@/shared/log';

const log = createLogger('desktop:update');

// The desktop shell updates itself from its own releases, apart from the web
// app it shows. It reports here when a new shell is downloading or ready, and
// installs it on request (a restart that reopens the window), so the page can
// show one update notice for both. A browser, or a shell older than this
// contract, has no bridge: every call here is a no-op.

export type DesktopUpdateStatus = 'none' | 'downloading' | 'ready';

export interface DesktopUpdateState {
  status: DesktopUpdateStatus;
  version: string;
}

const STATUSES: readonly DesktopUpdateStatus[] = ['none', 'downloading', 'ready'];

function getBridge(): Window['voiceRoomDesktopUpdate'] | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.voiceRoomDesktopUpdate;
}

export function normalizeDesktopUpdate(value: unknown): DesktopUpdateState {
  const record = isRecord(value) ? value : {};
  const status = isOneOf(STATUSES, record.status) ? record.status : 'none';
  return { status, version: typeof record.version === 'string' ? record.version : '' };
}

/** What a manual check answered. `ok` false: the check failed, or this build cannot check. */
export interface DesktopUpdateCheck extends DesktopUpdateState {
  ok: boolean;
}

/** Older shells have no manual check; the page then offers none. */
export function desktopUpdateCheckAvailable(): boolean {
  return typeof getBridge()?.check === 'function';
}

/** Asks the shell to look for a release now. Null when the shell cannot check at all. */
export async function checkDesktopUpdate(): Promise<DesktopUpdateCheck | null> {
  const bridge = getBridge();
  if (typeof bridge?.check !== 'function') return null;
  try {
    const answer: unknown = await bridge.check();
    return { ...normalizeDesktopUpdate(answer), ok: isRecord(answer) && answer.ok === true };
  } catch (error) {
    log.warn('desktop update check failed', errorContext(error));
    return { status: 'none', version: '', ok: false };
  }
}

/** Follows the shell's update; answers the unsubscribe. */
export function bindDesktopUpdate(onState: (state: DesktopUpdateState) => void): () => void {
  const bridge = getBridge();
  if (!bridge) return () => {};
  let disposed = false;
  const apply = (payload: unknown) => {
    if (!disposed) onState(normalizeDesktopUpdate(payload));
  };
  const unsubscribe = bridge.onState(apply);
  void Promise.resolve()
    .then(() => bridge.getState())
    .then(apply)
    .catch((error: unknown) => log.warn('desktop update state failed', errorContext(error)));
  return () => {
    disposed = true;
    unsubscribe();
  };
}

/** Restarts the shell into the downloaded version. */
export async function installDesktopUpdate(): Promise<boolean> {
  const bridge = getBridge();
  if (!bridge) return false;
  try {
    await bridge.install();
    return true;
  } catch (error) {
    log.warn('desktop update install failed', errorContext(error));
    return false;
  }
}
