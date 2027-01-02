// Who a Web Push is about, for the notification's icon. A caller passes it only
// where the notification names that person.

import { parsePushSender, type PushSender } from '@voiceroom/shared/notifications';
import { isOfficialAccount } from '@voiceroom/shared/official-account';
import { avatarUrl } from '../../lib/avatar-url.ts';

export function pushSender(
  user:
    | {
        id: string;
        login?: string | null | undefined;
        displayName?: string | null | undefined;
        avatarKey?: string | null | undefined;
        avatarColorKey?: string | null | undefined;
      }
    | null
    | undefined
): PushSender | undefined {
  // The service's own account keeps the VoiceRoom icon, as its chat keeps the mascot.
  if (!user || isOfficialAccount(user)) return undefined;
  const name = user.displayName || user.login;
  if (!name) return undefined;
  const sender = parsePushSender({ name, colorKey: user.avatarColorKey, avatarUrl: avatarUrl(user.avatarKey) });
  return sender ?? undefined;
}
