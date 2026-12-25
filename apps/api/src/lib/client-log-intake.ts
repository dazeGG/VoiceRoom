// Browser-sourced log records are untrusted input on a public route: they set
// the size of the log stream, and whatever they carry ends up in the same
// storage as server records. Everything here is therefore a hard cap applied
// before a record is emitted, never a best effort applied after.
import { isArray, isRecord } from '@voiceroom/shared/guards';

const CLIENT_LOG_LIMITS = Object.freeze({
  maxEvents: 100,
  maxMessageChars: 200,
  maxNamespaceChars: 64,
  maxContextKeys: 18,
  maxContextKeyChars: 32,
  maxContextValueChars: 200,
  maxSessionIdChars: 64,
  // Records older than this are a stale buffer replayed after the fact; they
  // are kept but stamped, so they are not mistaken for a live incident.
  maxAgeMs: 30 * 60 * 1000
});

const CLIENT_LOG_LEVELS = Object.freeze(['debug', 'info', 'warn', 'error'] as const);

export type ClientLogLevel = (typeof CLIENT_LOG_LEVELS)[number];
export type ClientLogContext = Record<string, string | number | boolean | null>;
export type ClientLogEvent = {
  level: ClientLogLevel;
  ns: string;
  msg: string;
  at: number;
  stale: boolean;
  ctx: ClientLogContext | undefined;
};
const NAMESPACE_PATTERN = /^[A-Za-z0-9:._-]+$/;
const SESSION_ID_PATTERN = /^[A-Za-z0-9._-]+$/;
// The public intake accepts flat diagnostic context, not credentials. Filter
// here rather than depending on the logger's case-sensitive redaction paths.
const SENSITIVE_CONTEXT_KEYS = new Set([
  'password',
  'passwordhash',
  'token',
  'sessiontoken',
  'refreshtoken',
  'accesstoken',
  'vrgatecredential',
  'authorization',
  'proxyauthorization',
  'cookie',
  'setcookie',
  'recoverycode',
  'recoverycodes',
  'email',
  'credential',
  'apikey',
  'apisecret',
  'privatekey',
  'secret'
]);

// Browser errors quote URLs, and URLs here carry secrets in their query: the
// LiveKit connect URL holds both the JWT and the gate credential. Queries and
// fragments are dropped, and anything shaped like a JWT or gate credential is
// masked wherever it appears.
//
// Secrets are masked before the text is cut to its cap, so these passes see a
// whole request body and must stay linear. One regular expression per secret
// is not: it rescans the same run from every place a scheme or a token could
// start. Each pass therefore splits the text into runs a match cannot leave
// and looks for the first match in each run once.
const URL_RUN = /[^\s"'<>]+/g;
// Matched backwards from "://", so each scheme is read once.
const URL_SCHEME = /(?<=\b[a-z][a-z0-9+.-]*):\/\//i;
const TOKEN_RUN = /[\w.-]+/g;
const JWT_START = /\beyJ[\w-]{8,}/;
const GATE_CREDENTIAL_START = /\bvrg1$/;

function dropUrlQuery(run: string): string {
  let from = 0;
  for (const { index } of run.matchAll(/[?#]/g)) {
    if (URL_SCHEME.test(run.slice(from, index))) return `${run.slice(0, index)}?…`;
    from = index + 1;
  }
  return run;
}

/** Where a three-part token starts in the first of its dot-separated parts, or -1. */
function tokenStart(first: string, second: string, third: string): number {
  const jwt = second.length >= 8 ? first.search(JWT_START) : -1;
  if (jwt >= 0) return jwt;
  return second && third ? first.search(GATE_CREDENTIAL_START) : -1;
}

function maskTokens(run: string): string {
  const parts = run.split('.');
  const kept: string[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const [first = '', second, third] = parts.slice(index, index + 3);
    const start = second === undefined || third === undefined ? -1 : tokenStart(first, second, third);
    if (start < 0) {
      kept.push(first);
      continue;
    }
    kept.push(`${first.slice(0, start)}[redacted]`);
    index += 2;
  }
  return kept.join('.');
}

function redactSecrets(text: string): string {
  return text.replace(URL_RUN, dropUrlQuery).replace(TOKEN_RUN, maskTokens);
}

// Control characters (U+0000-U+001F and U+007F) would let a caller forge
// extra lines in a line-delimited log stream, so they become spaces rather
// than escapes.
function blankControlCharacters(text: string): string {
  return Array.from(text, (char) => {
    const code = char.codePointAt(0) ?? 0;
    return code < 0x20 || code === 0x7f ? ' ' : char;
  }).join('');
}

function cleanText(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return '';
  return redactSecrets(blankControlCharacters(value)).trim().slice(0, maxChars);
}

function cleanSessionId(value: unknown): string {
  const text = cleanText(value, CLIENT_LOG_LIMITS.maxSessionIdChars);
  return SESSION_ID_PATTERN.test(text) ? text : '';
}

function cleanNamespace(value: unknown): string {
  const text = cleanText(value, CLIENT_LOG_LIMITS.maxNamespaceChars);
  return NAMESPACE_PATTERN.test(text) ? text : '';
}

function cleanLevel(value: unknown): ClientLogLevel {
  const text = typeof value === 'string' ? value.toLowerCase() : '';
  return CLIENT_LOG_LEVELS.find((level) => level === text) ?? 'info';
}

// Only primitives survive. An object or array would let a caller nest an
// arbitrarily large structure into one record, and a function or symbol has no
// meaning once serialized.
function cleanContext(value: unknown): ClientLogContext | undefined {
  if (!isRecord(value)) return undefined;
  const context: ClientLogContext = {};
  let keys = 0;
  for (const [rawKey, rawValue] of Object.entries(value)) {
    if (keys >= CLIENT_LOG_LIMITS.maxContextKeys) break;
    const key = cleanText(rawKey, CLIENT_LOG_LIMITS.maxContextKeyChars);
    if (!key || !NAMESPACE_PATTERN.test(key)) continue;
    if (key.split(/[.:]/).some((part) => SENSITIVE_CONTEXT_KEYS.has(part.replace(/[-_]/g, '').toLowerCase()))) continue;
    if (typeof rawValue === 'string') context[key] = cleanText(rawValue, CLIENT_LOG_LIMITS.maxContextValueChars);
    else if (typeof rawValue === 'number') context[key] = Number.isFinite(rawValue) ? rawValue : 0;
    else if (typeof rawValue === 'boolean' || rawValue === null) context[key] = rawValue;
    else continue;
    keys += 1;
  }
  return keys > 0 ? context : undefined;
}

function cleanTimestamp(value: unknown, now: number): { at: number; stale: boolean } {
  const at = Number(value);
  if (!Number.isFinite(at) || at <= 0) return { at: now, stale: false };
  // A clock ahead of the server is common enough that a future stamp is pulled
  // back rather than dropped; the record is still worth having.
  if (at > now) return { at: now, stale: false };
  return { at, stale: now - at > CLIENT_LOG_LIMITS.maxAgeMs };
}

function normalizeClientLogEvent(input: unknown, now: number): ClientLogEvent | null {
  if (!isRecord(input)) return null;
  const raw = input;
  const message = cleanText(raw.msg ?? raw.message, CLIENT_LOG_LIMITS.maxMessageChars);
  const namespace = cleanNamespace(raw.ns ?? raw.namespace);
  // A record with neither a message nor a namespace names nothing and would
  // only add volume.
  if (!message && !namespace) return null;
  const { at, stale } = cleanTimestamp(raw.at, now);
  return {
    level: cleanLevel(raw.level),
    ns: namespace || 'web',
    msg: message || namespace,
    at,
    stale,
    ctx: cleanContext(raw.ctx ?? raw.context)
  };
}

// Returns the records worth emitting plus how many were discarded, so the
// intake can report a caller sending malformed batches instead of silently
// dropping them.
function normalizeClientLogBatch(
  body: unknown,
  { now = Date.now() }: { now?: number } = {}
): { sessionId: string; events: ClientLogEvent[]; dropped: number } {
  const source = isRecord(body) ? body : {};
  const rawEvents = isArray(source.events) ? source.events : [];
  const considered = rawEvents.slice(0, CLIENT_LOG_LIMITS.maxEvents);
  const events: ClientLogEvent[] = [];
  for (const raw of considered) {
    const event = normalizeClientLogEvent(raw, now);
    if (event) events.push(event);
  }
  return {
    sessionId: cleanSessionId(source.sessionId),
    events,
    // Both the records that failed validation and the ones past the batch cap.
    dropped: rawEvents.length - events.length
  };
}

export { CLIENT_LOG_LIMITS, normalizeClientLogBatch };
