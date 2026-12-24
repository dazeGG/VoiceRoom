// How the admin panel names where someone sat: the system and browser of their
// socket, and the place their address is in, with a short form of the keyed
// hash that stands for the address (equal keys mean the same address).

import { isDesktopClient } from '@voiceroom/shared/account-security';
import type { ClientKind } from '@voiceroom/shared/contracts/admin';

interface Device {
  client: ClientKind | null;
  os: string | null;
  browser: string | null;
}

/** "Windows · Chrome"; only a desktop app names just its system, since its browser is itself. */
export function deviceLabel({ client, os, browser }: Device): string {
  const parts = isDesktopClient(client) ? [os] : [os, browser];
  return parts.filter((part): part is string => Boolean(part)).join(' · ');
}

/** The first characters of an address key, enough to tell keys apart at a glance. */
export function shortIpKey(ipKey: string | null): string {
  return ipKey ? `ip·${ipKey.slice(0, 6)}` : '';
}

/** The first characters of a guest's browser id. */
export function shortGuestId(guestId: string | null): string {
  return guestId ? `#${guestId.slice(0, 6)}` : '';
}
