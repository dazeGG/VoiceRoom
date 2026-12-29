// What the invitation remembers: refusals and the accounts that applied in
// localStorage, and the invitation a leave left for the next page in
// sessionStorage. Storage may be off or hold anything; neither may bring back an
// invitation that was refused or answered on this page.

import { Type } from 'typebox';
import { Value } from 'typebox/value';
import { LINK_TTL_MS, NEW_HISTORY, type History } from './r-beta';

const HISTORY_KEY = 'voice-room:r-beta';
const APPLIED_KEY = 'voice-room:r-beta:applied';
const PENDING_KEY = 'voice-room:r-beta:pending';
const LINK_KEY = 'voice-room:r-beta:link';
/** People play on after a stream: an invitation waits for them this long, then it is dropped. */
export const PENDING_TTL_MS = 2 * 60 * 60_000;

const StoredHistory = Type.Object({
  refusals: Type.Integer({ minimum: 0 }),
  silentUntil: Type.Number(),
  shown: Type.Boolean()
});

const Applied = Type.Array(Type.String());

const Pending = Type.Object({ at: Type.Number() });

export interface PendingInvitation {
  at: number;
}

// Holds the answer for as long as the page is open when it cannot be written down.
let inMemory: History | null = null;
const appliedHere = new Set<string>();
let linkHere: number | null = null;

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

function readApplied(): string[] {
  try {
    const raw = localStorage.getItem(APPLIED_KEY);
    const value: unknown = raw ? JSON.parse(raw) : null;
    return Value.Check(Applied, value) ? value : [];
  } catch {
    return [];
  }
}

export function hasApplied(userId: string): boolean {
  return appliedHere.has(userId) || readApplied().includes(userId);
}

export function rememberApplied(userId: string): void {
  try {
    localStorage.setItem(APPLIED_KEY, JSON.stringify([...new Set([...readApplied(), userId])]));
  } catch {
    appliedHere.add(userId);
  }
}

/** When a link into the test was followed; null once it is handled. */
export function writeLink(at: number | null): void {
  linkHere = null;
  try {
    if (at === null) localStorage.removeItem(LINK_KEY);
    else localStorage.setItem(LINK_KEY, String(at));
  } catch {
    linkHere = at;
  }
}

export function readLink(now: number): boolean {
  let at = linkHere;
  try {
    const raw = localStorage.getItem(LINK_KEY);
    if (raw !== null) at = Number(raw);
  } catch {
    // Without storage the link lasts as long as the page.
  }
  return at !== null && now - at <= LINK_TTL_MS;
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
