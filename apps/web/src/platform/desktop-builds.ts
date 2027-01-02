import { t } from '@/shared/i18n';
import type { DesktopAsset, DesktopRelease } from '@/api/desktop';
import { faApple, faLinux, faWindows, type IconDefinition } from '@fortawesome/free-brands-svg-icons';

export const QUARANTINE_CMD = 'sudo xattr -rd com.apple.quarantine /Applications/VoiceRoom.app';
export const APPIMAGE_CMD = 'chmod +x ./VoiceRoom*.AppImage';
/** Where the desktop builds are downloaded from. */
export const DOWNLOADS_ORIGIN = 'https://dl.voiceroom.ru';

/** A platform the desktop app is built for; each has one asset in a release. */
export type DesktopBuildId = keyof DesktopRelease['assets'];

export interface DesktopBuild {
  id: DesktopBuildId;
  label: string;
  ext: string;
  req: string;
  icon: IconDefinition;
  /** Fallback for builds that already have a stable installer address. */
  latestUrl?: string;
}

export const DESKTOP_BUILDS: DesktopBuild[] = [
  {
    id: 'mac-arm64',
    label: 'macOS · Apple Silicon',
    ext: '.dmg',
    req: 'macOS 13+',
    icon: faApple,
    latestUrl: `${DOWNLOADS_ORIGIN}/mac/VoiceRoom-arm64.dmg`
  },
  {
    id: 'mac-x64',
    label: 'macOS · Intel',
    ext: '.dmg',
    req: 'macOS 13+',
    icon: faApple,
    latestUrl: `${DOWNLOADS_ORIGIN}/mac/VoiceRoom-x64.dmg`
  },
  {
    id: 'win-x64',
    label: 'Windows · 64-bit',
    ext: '.exe',
    req: 'Windows 10/11',
    icon: faWindows,
    latestUrl: `${DOWNLOADS_ORIGIN}/windows/VoiceRoom-setup.exe`
  },
  {
    id: 'linux-x64',
    get label() {
      return t('Linux · 64-bit');
    },
    ext: '.AppImage',
    get req() {
      return t('64-bit');
    },
    icon: faLinux
  }
];

export function detectDesktopBuildId(): DesktopBuildId | null {
  try {
    const ua = `${navigator.userAgent || ''} ${navigator.platform || ''}`;
    if (/Android|CrOS|iPhone|iPad|iPod|Mobile/i.test(ua)) return null;
    if (/Win/i.test(ua)) return 'win-x64';
    if (/Linux/i.test(ua)) return 'linux-x64';
  } catch {
    // Default to Apple Silicon below.
  }
  return 'mac-arm64';
}

export function formatDesktopReleaseMeta(
  build: DesktopBuild,
  asset: DesktopAsset | null | undefined,
  release: DesktopRelease | null,
  releaseLoading: boolean
): string {
  if (releaseLoading) return t('Получаем последний релиз…');
  const size = asset ? t('~{p0} МБ', { p0: Math.round(asset.size / (1024 * 1024)) }) : '';
  const version = release ? `v${asset?.version ?? release.version}` : '';
  return [build.ext, size, build.req, version].filter(Boolean).join(' · ');
}
