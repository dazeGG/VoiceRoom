// Who is invited to the closed test of VoiceRoom R, when, and what they write to
// apply. Everything here is a pure decision; the store feeds it and the windows
// draw it.

import { getLocale, t } from '@/shared/i18n';

const MINUTE_MS = 60_000;
/** Own screen share in one call that is long enough to invite after. */
export const STREAM_MIN_MS = 5 * MINUTE_MS;
export const VOICE_MIN_MS = 10 * MINUTE_MS;
export const SILENCE_MS = 30 * 24 * 60 * MINUTE_MS;
/** How long the first showing cannot be closed. */
export const HOLD_MS = 3000;
/** A link into the test waits this long for the person to sign in. */
export const LINK_TTL_MS = 60 * MINUTE_MS;
export const WISH_MAX = 500;

export interface FinishedCall {
  durationMs: number;
  shareMs: number;
}

export function isWindows(userAgent: string): boolean {
  return /Windows/i.test(userAgent);
}

export function invites(call: FinishedCall): boolean {
  return call.shareMs >= STREAM_MIN_MS || call.durationMs >= VOICE_MIN_MS;
}

export interface History {
  /** «Не сейчас», a closed window or form, or a dismissed card. */
  refusals: number;
  silentUntil: number;
  /** The window was on screen before, so it no longer holds anyone. */
  shown: boolean;
}

export const NEW_HISTORY: History = { refusals: 0, silentUntil: 0, shown: false };

/** The window comes only to someone who has not said no: after that the home card takes its place. */
export function mayShowWindow(history: History): boolean {
  return history.refusals === 0;
}

export function mayShowCard(history: History, now: number): boolean {
  return history.refusals === 1 && now >= history.silentUntil;
}

export function refused(history: History, now: number): History {
  return { ...history, refusals: history.refusals + 1, silentUntil: now + SILENCE_MS };
}

export const USES = ['talk', 'stream', 'watch'] as const;
export type Use = (typeof USES)[number];

export function useLabel(use: Use): string {
  if (use === 'talk') return t('Общаюсь в играх');
  return use === 'stream' ? t('Стримлю игры') : t('Смотрю кино с друзьями');
}

export interface Application {
  uses: readonly Use[];
  wish: string;
  /** The computer exactly as the form shows it; empty when it is not sent. */
  computer: string;
}

/** What the person chose, as their own message to VoiceRoom. */
export function letter({ uses, wish, computer }: Application): string {
  const chosen = USES.filter((use) => uses.includes(use)).map((use) => useLabel(use).toLocaleLowerCase(getLocale()));
  const lines = [t('Хочу в закрытый тест VoiceRoom R.'), t('В VoiceRoom я {p0}.', { p0: chosen.join(', ') })];
  const words = wish.trim();
  if (words) lines.push(t('Хочется улучшить: {p0}', { p0: words }));
  if (computer) lines.push(t('Компьютер: {p0}', { p0: computer }));
  return lines.join('\n');
}
