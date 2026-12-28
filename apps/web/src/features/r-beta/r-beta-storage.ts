// What the invitation remembers: refusals in localStorage, and the invitation a
// leave left for the next page in sessionStorage. Storage may be off or hold
// anything; neither may bring back an invitation that was refused on this page.

import { Type } from 'typebox';
import { Value } from 'typebox/value';
import { NEW_HISTORY, type History, type InvitationKind } from './r-beta';

const HISTORY_KEY = 'voice-room:r-beta';
const PENDING_KEY = 'voice-room:r-beta:pending';
/** People play on after a stream: an invitation waits for them this long, then it is dropped. */
export const PENDING_TTL_MS = 2 * 60 * 60_000;

const StoredHistory = Type.Object({
  refusals: Type.Integer({ minimum: 0 }),
  silentUntil: Type.Number(),
  downloaded: Type.Boolean(),
  shown: Type.Boolean()
});

const Pending = Type.Object({
  kind: Type.Union([Type.Literal('stream'), Type.Literal('web'), Type.Literal('voice')]),
  durationMs: Type.Number({ minimum: 0 }),
  shareMs: Type.Number({ minimum: 0 }),
  at: Type.Number()
});

export interface PendingInvitation {
  kind: InvitationKind;
  durationMs: number;
  shareMs: number;
  at: number;
}

// Holds the answer for as long as the page is open when it cannot be written down.
let inMemory: History | null = null;

export function readHistory(): History {
  let raw: string | null;
  try {
    raw = localStorage.getItem(HISTORY_KEY);
  } catch {
    return inMemory ?? NEW_HISTORY;
  }
  if (inMemory) return inMemory;
  try {
    const value: unknown = raw ? JSON.parse(raw) : null;
    if (Value.Check(StoredHistory, value)) return value;
  } catch {
    // Damaged: as if nothing was stored.
  }
  return NEW_HISTORY;
}

export function writeHistory(history: History): void {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
    inMemory = null;
  } catch {
    inMemory = history;
  }
}

export function writePending(pending: PendingInvitation | null): void {
  try {
    if (pending) sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending));
    else sessionStorage.removeItem(PENDING_KEY);
  } catch {
    // The invitation then does not survive the page load.
  }
}

export function readPending(now: number): PendingInvitation | null {
  try {
    const raw = sessionStorage.getItem(PENDING_KEY);
    const value: unknown = raw ? JSON.parse(raw) : null;
    return Value.Check(Pending, value) && now - value.at <= PENDING_TTL_MS ? value : null;
  } catch {
    return null;
  }
}
