// What a search term may be and how a found message is quoted.

import {
  DM_SEARCH_MAX_LENGTH,
  DM_SEARCH_MIN_LENGTH,
  DM_SEARCH_SNIPPET_MAX_LENGTH
} from '@voiceroom/shared/contracts/messages';

/** The trimmed term, or null when its length in characters is out of bounds. */
export function searchTerm(value: string | undefined): string | null {
  const term = value?.trim() ?? '';
  const length = Array.from(term).length;
  // PostgreSQL text cannot hold NUL.
  if (length < DM_SEARCH_MIN_LENGTH || length > DM_SEARCH_MAX_LENGTH || term.includes('\u0000')) return null;
  return term;
}

// A cut may land inside a surrogate pair; the stray half is dropped.
const trimHalves = (text: string) => text.replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/gu, '');

/** One line of at most DM_SEARCH_SNIPPET_MAX_LENGTH characters around the first match, ellipses included. */
export function searchSnippet(body: string, term: string): string {
  const line = body.replace(/\s+/g, ' ').trim();
  const max = DM_SEARCH_SNIPPET_MAX_LENGTH;
  if (line.length <= max) return line;
  const needle = term.replace(/\s+/g, ' ').toLowerCase();
  const found = Math.max(0, line.toLowerCase().indexOf(needle));
  // Two places are kept for the ellipses.
  const size = max - 2;
  const lead = Math.max(0, Math.floor((size - needle.length) / 2));
  const start = Math.max(0, Math.min(found - lead, line.length - size));
  const end = start + size;
  return `${start > 0 ? '…' : ''}${trimHalves(line.slice(start, end))}${end < line.length ? '…' : ''}`;
}
