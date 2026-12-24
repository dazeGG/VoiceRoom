// What a chat message shows when it carries a theme code: the first code, and
// the text without it. The message itself is never changed.

import type { RoomMessageContentV1, RoomMessageSegmentV1 } from '@voiceroom/shared/room-message-content';
import { LIST_ITEM, QUOTE } from '@/shared/chat/chat-markdown';
import { matchThemeCode, type ThemeCodeMatch } from './theme-code';

export interface ThemeMessage {
  match: ThemeCodeMatch | null;
  /** The text to show. */
  text: string;
  content: RoomMessageContentV1 | null;
  /** Nothing but the code was written. */
  codeOnly: boolean;
}

const CACHE_LIMIT = 1000;
const cache = new Map<string, ThemeCodeMatch | null>();

function codeOf(text: string): ThemeCodeMatch | null {
  // Almost no message has a code, and decoding is not free on a long history.
  if (!/v[\s-]{0,8}r/i.test(text)) return null;
  const known = cache.get(text);
  if (known !== undefined) return known;
  const match = matchThemeCode(text);
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value ?? '');
  cache.set(text, match);
  return match;
}

interface Cut {
  start: number;
  end: number;
  insert: string;
}

// Walking the text by hand: an expression anchored at the end of a long stretch
// is retried from every position in it.
function runStart(text: string, end: number, belongs: (char: string) => boolean): number {
  let start = end;
  while (start > 0 && belongs(text.charAt(start - 1))) start -= 1;
  return start;
}

function runEnd(text: string, start: number, belongs: (char: string) => boolean): number {
  let end = start;
  while (end < text.length && belongs(text.charAt(end))) end += 1;
  return end;
}

const blank = (char: string) => char === ' ' || char === '\t';
const space = (char: string) => /\s/.test(char);
const word = (char: string) => !space(char);

interface Wrapper {
  mark: string;
  from: number;
  /** Brackets, backticks and fences may stand a line away; emphasis only touches. */
  loose: boolean;
}

/** A mark or a bracket that may open a pair around what starts at `start`. */
function openBefore(text: string, start: number): Wrapper | null {
  const lineEnd = text[start - 1] === '\n' ? start - 1 : start;
  const end = runStart(text, lineEnd, blank);
  const char = text.charAt(end - 1);
  if (char === '(') return { mark: char, from: end - 1, loose: true };
  if (!'`~*_|'.includes(char) || !char) return null;
  const from = runStart(text, end, (other) => other === char);
  const mark = text.slice(from, end);
  if (char === '`' || (char === '~' && mark.length > 2)) return { mark, from, loose: true };
  // The chat's emphasis, and the pair of bars people hide things with.
  if (end !== start || ((char === '~' || char === '|') && mark.length !== 2)) return null;
  return { mark, from, loose: false };
}

const letter = /[\p{L}\p{N}]/u;

/** Takes in the marks and brackets that wrap nothing but the code, pair by pair. */
function unwrap(text: string, start: number, end: number): { start: number; end: number } {
  for (let open = openBefore(text, start); open; open = openBefore(text, start)) {
    const close = open.mark === '(' ? ')' : open.mark;
    const after = open.loose ? (/^\n?[ \t]*/.exec(text.slice(end))?.[0] ?? '') : '';
    const closed = end + after.length + close.length;
    if (!text.startsWith(close, end + after.length)) break;
    // Underscores inside a word are part of it.
    if (open.mark.startsWith('_') && (letter.test(text.charAt(open.from - 1)) || letter.test(text.charAt(closed))))
      break;
    start = open.from;
    end = closed;
  }
  return { start, end };
}

/** A quote or a list line with nothing on it but the code goes with its mark. */
function wholeLine(text: string, start: number, end: number): { start: number; end: number } {
  const from = runStart(text, start, (char) => char !== '\n');
  const to = runEnd(text, end, blank);
  if (to < text.length && text[to] !== '\n') return { start, end };
  const head = text.slice(from, start);
  const marked = [QUOTE, LIST_ITEM].some((mark) => {
    const found = mark.exec(head);
    return found !== null && !head.slice(found[0].length).trim();
  });
  return marked ? { start: from, end: to } : { start, end };
}

/** The stretch of the text that goes away with the code, and what takes its place. */
function cutOf(text: string, code: string): Cut | null {
  let start = text.indexOf(code);
  if (start < 0) return null;
  let end = start + code.length;
  // Cutting a code out of an address would break the link.
  if (text.slice(runStart(text, start, word), runEnd(text, start, word)).includes('://')) return null;

  const wrapped = unwrap(text, start, end);
  ({ start, end } = wholeLine(text, wrapped.start, wrapped.end));
  start = runStart(text, start, blank);
  end = runEnd(text, end, blank);

  if (start === 0 || end === text.length) {
    start = runStart(text, start, space);
    end = runEnd(text, end, space);
    // Between words written around the code, nothing is left to separate.
    return { start, end, insert: '' };
  }
  const lineStart = text[start - 1] === '\n';
  const lineEnd = text[end] === '\n';
  // A line holding only the code goes away whole.
  if (lineStart && lineEnd) return { start, end: end + 1, insert: '' };
  const glued = lineStart || lineEnd || /[.,!?;:)]/.test(text.charAt(end));
  return { start, end, insert: glued ? '' : ' ' };
}

const segmentText = (segment: RoomMessageSegmentV1): string => (segment.type === 'text' ? segment.text : segment.label);

/** The content with the cut applied, or null when it would take a link or a mention apart. */
function cutContent(content: RoomMessageContentV1, { start, end, insert }: Cut): RoomMessageContentV1 | null {
  let offset = 0;
  const segments: RoomMessageSegmentV1[] = [];
  let inserted = false;
  for (const segment of content.segments) {
    const from = offset;
    offset += segmentText(segment).length;
    if (offset <= start || from >= end) {
      segments.push(segment);
      continue;
    }
    if (segment.type !== 'text') return null;
    const head = segment.text.slice(0, Math.max(0, start - from));
    const tail = segment.text.slice(Math.max(0, end - from));
    segments.push({ type: 'text', text: head + (inserted ? '' : insert) + tail });
    inserted = true;
  }
  return { ...content, segments };
}

export function themeMessage(text: string, content: RoomMessageContentV1 | null | undefined): ThemeMessage {
  const structured = content?.version === 1 ? content : null;
  const source = structured ? structured.segments.map(segmentText).join('') : text;
  const match = codeOf(source);
  const shown = { match, text, content: structured, codeOnly: false };
  if (!match) return shown;
  const cut = cutOf(source, match.code);
  if (!cut) return shown;
  const nextContent = structured && cutContent(structured, cut);
  if (structured && !nextContent) return shown;
  const nextText = source.slice(0, cut.start) + cut.insert + source.slice(cut.end);
  return { match, text: nextText, content: nextContent, codeOnly: !nextText.trim() };
}
