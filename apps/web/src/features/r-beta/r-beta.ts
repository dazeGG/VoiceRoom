// Who is invited to VoiceRoom R, when, and what may be said to them. Everything
// here is a pure decision; the store feeds it and the windows draw it.

import type { RBetaInvitation } from '@voiceroom/shared/contracts/r-beta';
import { DOWNLOADS_ORIGIN } from '@/platform/desktop-builds';

const MINUTE_MS = 60_000;
/** Own screen share in one call from which a stream is worth talking about. */
export const STREAM_MIN_MS = 5 * MINUTE_MS;
export const VOICE_MIN_MS = 10 * MINUTE_MS;
export const SILENCE_MS = 30 * 24 * 60 * MINUTE_MS;
/** How long the first showing cannot be closed. */
export const HOLD_MS = 3000;

/** `stream`: they shared a screen in the app. `web`: the same in a browser. `voice`: a long call in the app. */
export type InvitationKind = 'stream' | 'web' | 'voice';

export interface FinishedCall {
  durationMs: number;
  shareMs: number;
}

export function isWindows(userAgent: string): boolean {
  return /Windows/i.test(userAgent);
}

export function invitationKind(call: FinishedCall, desktopApp: boolean): InvitationKind | null {
  if (call.shareMs >= STREAM_MIN_MS) return desktopApp ? 'stream' : 'web';
  return desktopApp && call.durationMs >= VOICE_MIN_MS ? 'voice' : null;
}

export interface History {
  /** «Не сейчас», a closed window or a dismissed card. */
  refusals: number;
  silentUntil: number;
  downloaded: boolean;
  /** The window was on screen before, so it no longer holds anyone. */
  shown: boolean;
}

export const NEW_HISTORY: History = { refusals: 0, silentUntil: 0, downloaded: false, shown: false };

/** The window comes only to someone who has not said no: after that the home card takes its place. */
export function mayShowWindow(history: History): boolean {
  return !history.downloaded && history.refusals === 0;
}

export function mayShowCard(history: History, now: number): boolean {
  return !history.downloaded && history.refusals === 1 && now >= history.silentUntil;
}

export function refused(history: History, now: number): History {
  return { ...history, refusals: history.refusals + 1, silentUntil: now + SILENCE_MS };
}

/** The installer's address, only from our download server: the person is going to run it. */
export function downloadUrl(invitation: RBetaInvitation): string | null {
  if (!invitation.invite || !invitation.download) return null;
  try {
    const url = new URL(invitation.download.url);
    return url.origin === DOWNLOADS_ORIGIN ? url.href : null;
  } catch {
    return null;
  }
}

/** The whole number a claim may say, rounded down; null while there is nothing to claim. */
export function wholeTimes(gain: number | null): number | null {
  return gain !== null && gain >= 2 ? Math.floor(gain) : null;
}

/** The voice window is only its numbers, so without them there is no window. */
export function hasWindowFor(kind: InvitationKind, gain: RBetaInvitation['gain']): boolean {
  return kind !== 'voice' || (wholeTimes(gain.voiceCpu) !== null && gain.voiceMemoryMb !== null);
}

export type Mode = 'voice' | 'stream';
export const MODES: readonly Mode[] = ['voice', 'stream'];
export const NEEDED_MINUTES: Readonly<Record<Mode, number>> = { voice: 60, stream: 20 };

/** What the app measured about itself in one mode. */
export interface ModeLoad {
  minutes: number;
  /** Medians; null without a single minute. */
  cpu: number | null;
  memoryMb: number | null;
}

export interface Forecast {
  cpu: number;
  cpuAfter: number;
  memoryMb: number;
  memoryAfterMb: number;
  /** How many times less processor, rounded down: whole from 2, to a tenth below. */
  times: number;
  savedMb: number;
}

const tenth = (value: number) => Math.round(value * 10) / 10;
const tens = (value: number) => Math.round(value / 10) * 10;

function gainOf(mode: Mode, gain: RBetaInvitation['gain']): { cpu: number; memoryMb: number } | null {
  const cpu = mode === 'voice' ? gain.voiceCpu : gain.streamCpu;
  const memoryMb = mode === 'voice' ? gain.voiceMemoryMb : gain.streamMemoryMb;
  return cpu === null || memoryMb === null ? null : { cpu, memoryMb };
}

/** The person's own numbers beside what R would take; null unless both get better. */
export function forecast(mode: Mode, load: ModeLoad, gain: RBetaInvitation['gain']): Forecast | null {
  const known = gainOf(mode, gain);
  if (!known || load.minutes < NEEDED_MINUTES[mode] || load.cpu === null || load.memoryMb === null) return null;
  const cpu = tenth(load.cpu);
  const cpuAfter = tenth(load.cpu / known.cpu);
  const memoryMb = tens(load.memoryMb);
  const memoryAfterMb = tens(known.memoryMb);
  if (cpuAfter >= cpu || memoryAfterMb >= memoryMb) return null;
  const times = wholeTimes(known.cpu) ?? Math.floor(known.cpu * 10) / 10;
  if (times <= 1) return null;
  return { cpu, cpuAfter, memoryMb, memoryAfterMb, times, savedMb: memoryMb - memoryAfterMb };
}

export type Comparison =
  | { state: 'ready'; forecasts: Partial<Record<Mode, Forecast>> }
  /** No mode has enough minutes yet; `modes` are the ones that could be compared later. */
  | { state: 'collecting'; modes: Mode[] }
  /** Nothing honest to show: no comparison button at all. */
  | { state: 'none' };

export function compare(loads: Readonly<Record<Mode, ModeLoad>>, gain: RBetaInvitation['gain']): Comparison {
  const modes = MODES.filter((mode) => gainOf(mode, gain));
  const forecasts: Partial<Record<Mode, Forecast>> = {};
  for (const mode of modes) {
    const result = forecast(mode, loads[mode], gain);
    if (result) forecasts[mode] = result;
  }
  if (Object.keys(forecasts).length) return { state: 'ready', forecasts };
  const enough = modes.some((mode) => loads[mode].minutes >= NEEDED_MINUTES[mode]);
  return modes.length && !enough ? { state: 'collecting', modes } : { state: 'none' };
}
