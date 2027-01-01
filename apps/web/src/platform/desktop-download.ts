import { fetchDesktopRelease, type DesktopRelease } from '@/api/desktop';
import { DESKTOP_BUILDS, DOWNLOADS_ORIGIN, detectDesktopBuildId, type DesktopBuildId } from './desktop-builds';

function triggerDesktopDownload(url: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function isOurs(value: string): boolean {
  try {
    return new URL(value).origin === DOWNLOADS_ORIGIN;
  } catch {
    return false;
  }
}

export function desktopBuildUrl(release: DesktopRelease | null, buildId: DesktopBuildId): string | undefined {
  const asset = release?.assets[buildId];
  // An installer the user will run: follow only our download server, whatever
  // the API answered.
  return asset && isOurs(asset.url) ? asset.url : DESKTOP_BUILDS.find((build) => build.id === buildId)?.latestUrl;
}

export function startDesktopBuildDownload(release: DesktopRelease | null, buildId: DesktopBuildId): void {
  const url = desktopBuildUrl(release, buildId);
  if (url) triggerDesktopDownload(url);
}

/**
 * A download action for this device's build. The release is requested as soon
 * as the action is created, so a later click usually starts the download inside
 * the same gesture instead of after a request the browser may treat as a popup.
 */
export function createDesktopDownload(): () => Promise<void> {
  let release: DesktopRelease | null = null;
  const pending = fetchDesktopRelease()
    .then((latest) => (release = latest))
    .catch(() => null);
  return async () => {
    const buildId = detectDesktopBuildId();
    if (buildId) startDesktopBuildDownload(release ?? (await pending), buildId);
  };
}
