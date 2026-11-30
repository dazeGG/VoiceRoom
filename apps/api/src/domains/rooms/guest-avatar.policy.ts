import { createHash } from 'node:crypto';
import { detectImageFormat } from '../../lib/image-signature.mts';

export interface GuestAvatar {
  bytes: Buffer;
  contentType: 'image/png' | 'image/webp';
  version: string;
  accent: string | null;
}

/** Resolve a data URL already checked by the realtime schema. */
export function resolveGuestAvatar(
  dataUrl: string | null,
  accent: string | null | undefined,
  previous: GuestAvatar | null = null
): GuestAvatar | null {
  if (dataUrl === null) return null;

  const version = createHash('sha256').update(dataUrl).digest('hex').slice(0, 24);
  const color = accent ?? null;
  if (previous?.version === version) {
    return previous.accent === color ? previous : { ...previous, accent: color };
  }

  const separator = dataUrl.indexOf(',');
  const bytes = Buffer.from(dataUrl.slice(separator + 1), 'base64');
  const format = detectImageFormat(bytes);
  if ((format !== 'webp' && format !== 'png') || dataUrl.slice(0, separator) !== `data:image/${format};base64`) {
    return previous;
  }
  return { bytes, contentType: `image/${format}`, version, accent: color };
}
