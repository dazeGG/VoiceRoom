import { DesktopRelease, type DesktopAsset } from '@voiceroom/shared/contracts/ops';
import { api } from './client';

export type { DesktopAsset, DesktopRelease };

/** Latest desktop release metadata, read from the download server and cached by the API. */
export function fetchDesktopRelease(): Promise<DesktopRelease> {
  return api.get('/api/desktop/latest', DesktopRelease);
}
