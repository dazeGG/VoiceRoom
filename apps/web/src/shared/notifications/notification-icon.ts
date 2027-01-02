// The icon of a push about a person: their photo, or the letter circle the
// kit Avatar draws for an account without one. It runs in the service worker,
// so it imports only the kit's plain colour and initial rules.

import type { PushSender } from '@voiceroom/shared/notifications';
import { getAvatarColor } from '@voiceroom/ui-kit/avatar-colors';
import { avatarInitial } from '@voiceroom/ui-kit/avatar-initial';

export const APP_NOTIFICATION_ICON = '/voiceroom-icon-192.png';

const SIZE = 192;
const DRAW_TIMEOUT_MS = 500;
// A colour no avatar uses, to tell whether the canvas read the next one.
const UNSET_FILL = '#010203';

// A canvas that cannot read a colour keeps the previous one, which would hide the letter.
function fill(context: OffscreenCanvasRenderingContext2D, color: string): void {
  context.fillStyle = UNSET_FILL;
  context.fillStyle = color;
  if (context.fillStyle === UNSET_FILL) throw new Error('The canvas cannot read the avatar colour');
}

// A data URL: a service worker cannot create blob URLs.
async function letterCircle({ name, colorKey }: PushSender): Promise<string> {
  const canvas = new OffscreenCanvas(SIZE, SIZE);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No 2d context');
  const { background, foreground } = getAvatarColor(colorKey);
  fill(context, background);
  context.beginPath();
  context.arc(SIZE / 2, SIZE / 2, SIZE / 2, 0, 2 * Math.PI);
  context.fill();
  fill(context, foreground);
  context.font = `600 ${SIZE * 0.44}px system-ui, sans-serif`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(avatarInitial(name), SIZE / 2, SIZE / 2);
  const image = await canvas.convertToBlob({ type: 'image/png' });
  const bytes = new Uint8Array(await image.arrayBuffer());
  return `data:image/png;base64,${btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))}`;
}

/** Never rejects and never waits long: a push that shows nothing costs WebKit the subscription. */
export async function notificationIcon(sender: PushSender | undefined): Promise<string> {
  if (!sender) return APP_NOTIFICATION_ICON;
  if (sender.avatarUrl) return sender.avatarUrl;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve(APP_NOTIFICATION_ICON), DRAW_TIMEOUT_MS);
  });
  try {
    return await Promise.race([letterCircle(sender), late]);
  } catch {
    return APP_NOTIFICATION_ICON;
  } finally {
    clearTimeout(timer);
  }
}
