import { isArray, isOneOf, isRecord } from '@voiceroom/shared/guards';
import { createLogger, errorContext } from '@/shared/log';

const log = createLogger('desktop:overlay');

export const OVERLAY_ANCHORS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
export type OverlayAnchor = (typeof OVERLAY_ANCHORS)[number];
export const OVERLAY_AVATAR_SIZES = ['small', 'medium', 'large'] as const;
export type OverlayAvatarSize = (typeof OVERLAY_AVATAR_SIZES)[number];
export const OVERLAY_NAME_MODES = ['always', 'speaking', 'never'] as const;
export type OverlayNameMode = (typeof OVERLAY_NAME_MODES)[number];
export const OVERLAY_PARTICIPANTS = ['all', 'speaking'] as const;
export type OverlayParticipants = (typeof OVERLAY_PARTICIPANTS)[number];
/** The darkness of the plate under a name, in percent. */
export const OVERLAY_NAME_BACKGROUND_MIN = 20;
export const OVERLAY_NAME_BACKGROUND_MAX = 80;
export const OVERLAY_NAME_BACKGROUND_STEP = 5;
export const OVERLAY_NAME_BACKGROUND_DEFAULT = 60;

export interface DesktopOverlayParticipant {
  avatarAccent?: string;
  avatarColorKey?: string;
  avatarUrl?: string;
  id: string;
  name: string;
  micMuted: boolean;
  outputMuted: boolean;
  self: boolean;
  speaking: boolean;
  streaming: boolean;
  /** This participant is watching MY screen share right now. */
  watching: boolean;
}

// The overlay always lets clicks through and never fades anybody,
// so only these preferences are configurable. The four optional keys exist only
// on a shell that has them: an older shell leaves them out of `getSettings`, and
// the settings page keeps its old behaviour for each missing one (names as one
// switch through `showNames`, no other rows).
export interface DesktopOverlaySettings {
  enabled: boolean;
  anchor: OverlayAnchor;
  avatarSize: OverlayAvatarSize;
  showNames: boolean;
  allowedExecutables: string[];
  nameMode?: OverlayNameMode;
  participants?: OverlayParticipants;
  nameBackground?: number;
  showViewers?: boolean;
}

export interface DesktopOverlayForeground {
  exe: string;
  game: boolean;
  label: string;
  reason: string;
  title: string;
}

export type DesktopOverlayPatch = Partial<DesktopOverlaySettings>;

const DEFAULT_SETTINGS: DesktopOverlaySettings = {
  anchor: 'top-left',
  avatarSize: 'medium',
  enabled: true,
  showNames: true,
  allowedExecutables: []
};

function getBridge(): Window['voiceRoomDesktopOverlay'] | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.voiceRoomDesktopOverlay;
}

export function isOverlayAnchor(value: unknown): value is OverlayAnchor {
  return isOneOf(OVERLAY_ANCHORS, value);
}

export function isOverlayAvatarSize(value: unknown): value is OverlayAvatarSize {
  return isOneOf(OVERLAY_AVATAR_SIZES, value);
}

export function isOverlayNameMode(value: unknown): value is OverlayNameMode {
  return isOneOf(OVERLAY_NAME_MODES, value);
}

export function isOverlayParticipants(value: unknown): value is OverlayParticipants {
  return isOneOf(OVERLAY_PARTICIPANTS, value);
}

/** A whole percent inside the supported range, or null for anything else. */
export function overlayNameBackground(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  if (rounded < OVERLAY_NAME_BACKGROUND_MIN || rounded > OVERLAY_NAME_BACKGROUND_MAX) return null;
  return rounded;
}

export function normalizeOverlaySettings(value: unknown): DesktopOverlaySettings | null {
  if (!isRecord(value)) return null;
  const source = value;
  const settings: DesktopOverlaySettings = {
    anchor: isOverlayAnchor(source.anchor) ? source.anchor : DEFAULT_SETTINGS.anchor,
    avatarSize: isOverlayAvatarSize(source.avatarSize) ? source.avatarSize : DEFAULT_SETTINGS.avatarSize,
    enabled: source.enabled !== false,
    showNames: source.showNames !== false,
    allowedExecutables: isArray(source.allowedExecutables)
      ? source.allowedExecutables.filter((item): item is string => typeof item === 'string' && Boolean(item))
      : []
  };
  // Each new key is kept only when the shell sent a valid value for it.
  if (isOverlayNameMode(source.nameMode)) settings.nameMode = source.nameMode;
  if (isOverlayParticipants(source.participants)) settings.participants = source.participants;
  const background = overlayNameBackground(source.nameBackground);
  if (background !== null) settings.nameBackground = background;
  if (typeof source.showViewers === 'boolean') settings.showViewers = source.showViewers;
  return settings;
}

export function desktopOverlayAvailable(): boolean {
  const bridge = getBridge();
  return Boolean(bridge?.getSettings && bridge?.setSettings);
}

export async function readDesktopOverlaySettings(): Promise<DesktopOverlaySettings | null> {
  const bridge = getBridge();
  if (!bridge?.getSettings) return null;
  try {
    return normalizeOverlaySettings(await bridge.getSettings());
  } catch (error) {
    log.warn('desktop overlay settings read failed', errorContext(error));
    return null;
  }
}

export async function updateDesktopOverlaySettings(patch: DesktopOverlayPatch): Promise<DesktopOverlaySettings | null> {
  const bridge = getBridge();
  if (!bridge?.setSettings) return null;
  const payload: DesktopOverlayPatch = {};
  if (typeof patch.enabled === 'boolean') payload.enabled = patch.enabled;
  if (isOverlayAnchor(patch.anchor)) payload.anchor = patch.anchor;
  if (isOverlayAvatarSize(patch.avatarSize)) payload.avatarSize = patch.avatarSize;
  if (typeof patch.showNames === 'boolean') payload.showNames = patch.showNames;
  if (isOverlayNameMode(patch.nameMode)) payload.nameMode = patch.nameMode;
  if (isOverlayParticipants(patch.participants)) payload.participants = patch.participants;
  const background = overlayNameBackground(patch.nameBackground);
  if (background !== null) payload.nameBackground = background;
  if (typeof patch.showViewers === 'boolean') payload.showViewers = patch.showViewers;
  if (Array.isArray(patch.allowedExecutables)) payload.allowedExecutables = patch.allowedExecutables;
  try {
    return normalizeOverlaySettings(await bridge.setSettings(payload));
  } catch (error) {
    log.warn('desktop overlay settings update failed', errorContext(error));
    return null;
  }
}

function normalizeForeground(value: unknown): DesktopOverlayForeground | null {
  if (!isRecord(value)) return null;
  const source = value;
  return {
    exe: typeof source.exe === 'string' ? source.exe : '',
    game: source.game === true,
    label: typeof source.label === 'string' ? source.label : '',
    reason: typeof source.reason === 'string' ? source.reason : '',
    title: typeof source.title === 'string' ? source.title : ''
  };
}

export async function readDesktopOverlayForeground(): Promise<DesktopOverlayForeground | null> {
  const bridge = getBridge();
  if (!bridge?.getForeground) return null;
  try {
    return normalizeForeground(await bridge.getForeground());
  } catch (error) {
    log.warn('desktop overlay foreground read failed', errorContext(error));
    return null;
  }
}

export async function addDesktopOverlayGame(exe?: string): Promise<DesktopOverlaySettings | null> {
  const bridge = getBridge();
  if (!bridge?.addGame) return null;
  try {
    return normalizeOverlaySettings(await bridge.addGame(exe));
  } catch (error) {
    log.warn('desktop overlay add game failed', errorContext(error));
    return null;
  }
}

export async function removeDesktopOverlayGame(exe: string): Promise<DesktopOverlaySettings | null> {
  const bridge = getBridge();
  if (!bridge?.removeGame) return null;
  try {
    return normalizeOverlaySettings(await bridge.removeGame(exe));
  } catch (error) {
    log.warn('desktop overlay remove game failed', errorContext(error));
    return null;
  }
}

let lastSnapshotKey = '';

export function syncDesktopOverlaySnapshot(participants: DesktopOverlayParticipant[]): void {
  const bridge = getBridge();
  if (typeof bridge?.setSnapshot !== 'function') return;
  const payload = { participants };
  const key = JSON.stringify(payload);
  if (key === lastSnapshotKey) return;
  lastSnapshotKey = key;
  void Promise.resolve()
    .then(() => bridge.setSnapshot(payload))
    .catch((error: unknown) => {
      if (lastSnapshotKey === key) lastSnapshotKey = '';
      log.warn('desktop overlay snapshot sync failed', errorContext(error));
    });
}
