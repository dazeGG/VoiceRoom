// What a chat message shows when it carries a theme code: the first code, and
// the text without it. The message itself is never changed.

import type { RoomMessageContentV1, RoomMessageSegmentV1 } from '@voiceroom/shared/room-message-content';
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
  if (!/v[\s-]*r/i.test(text)) return null;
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

/** The stretch of the text that goes away with the code, and what takes its place. */
function cutOf(text: string, code: string): Cut | null {
  let start = text.indexOf(code);
  if (start < 0) return null;
  let end = start + code.length;
  // Cutting a code out of an address would break the link.
  const token = (/\S*$/.exec(text.slice(0, start))?.[0] ?? '') + (/^\S*/.exec(text.slice(start))?.[0] ?? '');
  if (token.includes('://')) return null;

  // Code marks and brackets around nothing but the code go with it.
  const open = /(`+|\()[ \t]*\n?$/.exec(text.slice(0, start));
  if (open?.[1]) {
    const close = open[1] === '(' ? ')' : open[1];
    const after = /^\n?[ \t]*/.exec(text.slice(end))?.[0] ?? '';
    if (text.startsWith(close, end + after.length)) {
      start -= open[0].length;
      end += after.length + close.length;
    }
  }
  while (start > 0 && ' \t'.includes(text.charAt(start - 1))) start -= 1;
  while (end < text.length && ' \t'.includes(text.charAt(end))) end += 1;

  if (start === 0 || end === text.length) {
    while (start > 0 && /\s/.test(text.charAt(start - 1))) start -= 1;
    while (end < text.length && /\s/.test(text.charAt(end))) end += 1;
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
