// Validators both sides agree on: ids, tokens, names, logins, passwords,
// avatar colours, presence and screen-share profiles. Each returns the clean
// value or an empty string, never throws.

import { Value } from 'typebox/value';
import { PresenceStatus } from './contracts/users.ts';
import visualIdentity, { isAvatarColorKey, type AvatarColorKey } from './visual-identity.ts';

export type { AvatarColorKey };
export { isAvatarColorKey };

export const SCREEN_PROFILE_IDS: ReadonlySet<string> = new Set([
  'balanced',
  'balanced-5',
  'balanced-15',
  'balanced-30',
  'balanced-60',
  'high',
  'high-5',
  'high-15',
  'high-30',
  'high-60',
  'low',
  'low-15',
  'low-30',
  'source',
  'source-5',
  'source-15',
  'source-30',
  'source-60'
]);

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

export function normalizeRoomId(value: unknown): string {
  if (typeof value !== 'string') return '';
  const roomId = value.trim();
  return /^[A-Za-z0-9_-]{3,48}$/.test(roomId) ? roomId : '';
}

export function createRoomCode(): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join('');
}

export function normalizePeerId(value: unknown): string {
  if (typeof value !== 'string') return '';
  const peerId = value.trim();
  return /^[A-Za-z0-9_-]{8,80}$/.test(peerId) ? peerId : '';
}

// `auth-<userId>` is the peer id the API assigns to a signed-in user's lobby
// messages and typing. It carries account authorship, so no connection may
// claim it as its own room peer id: a guest holding `auth-<victim>` would
// otherwise pass the peer-author checks on the victim's messages.
export const ACCOUNT_PEER_ID_PREFIX = 'auth-' as const;

export function accountPeerIdFor(userId: unknown): string {
  return typeof userId === 'string' && userId ? normalizePeerId(`${ACCOUNT_PEER_ID_PREFIX}${userId}`) : '';
}

export function isReservedPeerId(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    (isLiveKitOnlyIdentity(value) || value.trim().toLowerCase().startsWith(ACCOUNT_PEER_ID_PREFIX))
  );
}

/** SFU identities in this namespace never represent separate VoiceRoom peers. */
export function isLiveKitOnlyIdentity(identity: string): boolean {
  return identity.includes('#');
}

export function nativeVoiceIdentity(peerId: string, leaseId: string): string {
  // Compact the UUID without truncating any of the lease identity.
  return `${peerId}#voice.${leaseId.replaceAll('-', '')}`;
}

/** An SFU microphone owner gets a fresh identity for every transfer. */
export function nativeVoiceOwnerIdentity(peerId: string, leaseId: string): string {
  return `${peerId}#owner.${leaseId.replaceAll('-', '')}`;
}

export function nativeVoiceMediaIdentity(peerId: string, mediaLeaseId: string): string {
  return `${peerId}#media.${mediaLeaseId.replaceAll('-', '')}`;
}

export function normalizeSessionToken(value: unknown): string {
  if (typeof value !== 'string') return '';
  const token = value.trim();
  return /^[A-Za-z0-9_-]{32,128}$/.test(token) ? token : '';
}

/**
 * A guest's browser keeps one random id across visits, so the admin panel can
 * tell one guest's stays apart from another's behind the same address. Only a
 * UUID is taken; anything else is no id at all.
 */
export function normalizeGuestId(value: unknown): string {
  if (typeof value !== 'string') return '';
  const guestId = value.trim().toLowerCase();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(guestId) ? guestId : '';
}

export function cleanName(value: unknown): string {
  if (typeof value !== 'string') return 'Guest';
  const compact = value.replace(/\s+/g, ' ').trim();
  if (!compact) return 'Guest';
  return compact.slice(0, 40);
}

// Account login: lower-cased handle, 3–32 chars of [a-z0-9._-]. Returns '' when
// the value can't be a valid login so callers can branch on the empty string.
export function normalizeLogin(value: unknown): string {
  if (typeof value !== 'string') return '';
  const login = value.trim().toLowerCase();
  return /^[a-z0-9._-]{3,32}$/.test(login) ? login : '';
}

// Optional display name shown to other people. Unlike cleanName it never
// substitutes a "Guest" fallback: an empty result means "not provided".
export function cleanDisplayName(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, 40);
}

// Cyrillic and digit look-alikes of Latin letters, so "VоiсeRооm" with
// Cyrillic о and с or "V0iceRoom" read as the service's name too.
const LOOKALIKES: Record<string, string> = {
  а: 'a',
  в: 'b',
  е: 'e',
  ё: 'e',
  и: 'u',
  й: 'u',
  к: 'k',
  м: 'm',
  н: 'h',
  о: 'o',
  р: 'p',
  с: 'c',
  т: 't',
  у: 'y',
  х: 'x',
  '0': 'o',
  '1': 'i',
  '3': 'e',
  l: 'i',
  '|': 'i',
  '!': 'i'
};
const SERVICE_NAMES = ['voiceroom', 'войсрум', 'воисрум'];

/**
 * Whether a name or login poses as the service itself ("VoiceRoom",
 * "voice_room", "Войс Рум", "VoiceRoom Support"): only the official account
 * may carry it.
 */
export function isReservedName(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const lower = value.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
  const cyrillic = lower.replace(/[^а-яё]/g, '');
  const latin = Array.from(lower, (char) => LOOKALIKES[char] ?? char)
    .join('')
    .replace(/[^a-z]/g, '');
  return SERVICE_NAMES.some((name) => cyrillic.includes(name) || latin.includes(name));
}

/** A guest's name in a room: one posing as the service becomes "Guest". */
export function cleanGuestName(value: unknown): string {
  const name = cleanName(value);
  return isReservedName(name) ? 'Guest' : name;
}

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 200;

export function isValidPassword(value: unknown): boolean {
  return typeof value === 'string' && value.length >= PASSWORD_MIN_LENGTH && value.length <= PASSWORD_MAX_LENGTH;
}

// Optional room name shown in the lobby and in-room. Empty result means "no
// name" (the room is then identified by its code).
export function cleanRoomName(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, 60);
}

// The avatar colour order lives in visual-identity.json and the names in
// visual-identity.ts, so the API and the web read the same list; the web owns
// the rendering values.
export const AVATAR_COLOR_KEYS: readonly AvatarColorKey[] = visualIdentity.AVATAR_COLOR_KEYS;

export function cleanAvatarColorKey(value: unknown): AvatarColorKey | '' {
  return isAvatarColorKey(value) ? value : '';
}

export function isPresenceStatus(value: unknown): value is PresenceStatus {
  return Value.Check(PresenceStatus, value);
}

export function cleanPresenceStatus(value: unknown): PresenceStatus | '' {
  return isPresenceStatus(value) ? value : '';
}

export function cleanStreamId(value: unknown): string {
  if (typeof value !== 'string') return '';
  const streamId = value.trim();
  return /^[A-Za-z0-9_.:-]{1,120}$/.test(streamId) ? streamId : '';
}

export function cleanScreenProfileId(value: unknown): string {
  if (typeof value !== 'string') return '';
  const profileId = value.trim();
  return SCREEN_PROFILE_IDS.has(profileId) ? profileId : '';
}

export function cleanLiveKitUrl(value: unknown): string {
  if (typeof value !== 'string') return '';
  const url = value.trim();
  return /^wss?:\/\/[^\s/$.?#].[^\s]*$/i.test(url) ? url : '';
}
