// The invitation to VoiceRoom R. A call the person left may queue it; it opens
// only once somebody can see it and nothing else is in the way, and anything
// more urgent (a call, a ring, a room) puts it away without counting as a no.

import { isRecord } from '@voiceroom/shared/guards';
import { defineStore } from 'pinia';
import { computed, ref, shallowRef } from 'vue';
import { fetchRBetaInvitation, type RBetaInvitation } from '@/api/r-beta';
import { useToastsStore } from '@/features/home/model/toasts.store';
import { isAppVisible, onAppVisibilityChange } from '@/platform/app-visibility';
import { triggerDesktopDownload } from '@/platform/desktop-download';
import { readDesktopRuntime } from '@/platform/desktop-system';
import { useCallActivityStore } from '@/shared/call-activity.store';
import { t } from '@/shared/i18n';
import {
  compare,
  downloadUrl,
  hasWindowFor,
  HOLD_MS,
  invitationKind,
  isWindows,
  mayShowCard,
  mayShowWindow,
  refused,
  type Comparison,
  type FinishedCall,
  type History,
  type Mode,
  type ModeLoad
} from './r-beta';
import { readModeLoads } from './r-beta-load';
import {
  PENDING_TTL_MS,
  readHistory,
  readPending,
  writeHistory,
  writePending,
  type PendingInvitation
} from './r-beta-storage';

export type RBetaView = 'invitation' | 'compare' | 'collecting' | 'how';

export interface Hardware {
  cpu: string;
  memoryGb: number;
}

/** What one window or card is about: the answer of the API and this computer's own minutes. */
export interface Offer {
  invitation: RBetaInvitation;
  loads: Record<Mode, ModeLoad>;
  /** Null where the app cannot measure itself: a browser. */
  comparison: Comparison | null;
}

/** A leave is followed by the page it leads to and, sometimes, by «Как прошёл звонок?». */
const SETTLE_MS = 1500;
/** A call noted longer ago than this did not end with this leave. */
const FINISHED_TTL_MS = 10_000;

const onWindows = () => typeof navigator !== 'undefined' && isWindows(navigator.userAgent);
const inDesktopApp = () => readDesktopRuntime()?.isDesktop === true;

/** A dialog that would be covered; popovers and inline panels are not modal. */
const otherDialogOpen = () =>
  Boolean(document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"]'));

function offerOf(invitation: RBetaInvitation): Offer {
  const loads = readModeLoads();
  const measures = inDesktopApp() && typeof window.voiceRoomDesktopLoad?.read === 'function';
  return { invitation, loads, comparison: measures ? compare(loads, invitation.gain) : null };
}

async function fetchOffer(): Promise<Offer | null> {
  try {
    const invitation = await fetchRBetaInvitation();
    return downloadUrl(invitation) ? offerOf(invitation) : null;
  } catch {
    // No invitation is the same as no endpoint: nothing to show and nothing to report.
    return null;
  }
}

export const useRBetaStore = defineStore('r-beta', () => {
  const callActivity = useCallActivityStore();
  const toasts = useToastsStore();

  const view = ref<RBetaView | null>(null);
  /** The window the open view came from: closing one that was an invitation is a no. */
  const origin = ref<'invitation' | 'card'>('invitation');
  const offer = shallowRef<Offer | null>(null);
  const call = shallowRef<PendingInvitation | null>(null);
  const held = ref(false);
  const card = shallowRef<Offer | null>(null);
  const hardware = shallowRef<Hardware | null>(null);

  let started: { at: number; shareMs: number; shareSince: number | null } | null = null;
  let finished: (FinishedCall & { at: number }) | null = null;
  /** A hang-up reported before the call itself is torn down, as a direct call's is. */
  let leftAt = 0;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  let stopWaiting: (() => void) | undefined;

  const comparable = computed(() => (offer.value?.comparison?.state ?? 'none') !== 'none');

  /** Puts everything away without counting it as a refusal. */
  function interrupt(): void {
    generation += 1;
    stopWaiting?.();
    clearTimeout(timer);
    clearTimeout(holdTimer);
    writePending(null);
    held.value = false;
    view.value = null;
  }

  function callStarted(sharing: boolean): void {
    interrupt();
    const now = Date.now();
    finished = null;
    leftAt = 0;
    started = { at: now, shareMs: 0, shareSince: sharing ? now : null };
  }

  function sharingChanged(sharing: boolean): void {
    if (!started) return;
    const now = Date.now();
    if (started.shareSince !== null) started.shareMs += now - started.shareSince;
    started.shareSince = sharing ? now : null;
  }

  function callEnded(): void {
    if (!started) return;
    sharingChanged(false);
    const now = Date.now();
    finished = { durationMs: now - started.at, shareMs: started.shareMs, at: now };
    started = null;
    if (now - leftAt <= FINISHED_TTL_MS) queue(false);
    leftAt = 0;
  }

  /** The person left the call themselves; `asked` when «Как прошёл звонок?» is asked about it. */
  function callLeft(asked: boolean): void {
    if (!started) queue(asked);
    else if (!asked) leftAt = Date.now();
  }

  function queue(asked: boolean): void {
    const last = finished;
    finished = null;
    const now = Date.now();
    if (!last || asked || now - last.at > FINISHED_TTL_MS || !onWindows()) return;
    const kind = invitationKind(last, inDesktopApp());
    if (!kind || !mayShowWindow(readHistory())) return;
    writePending({ kind, durationMs: last.durationMs, shareMs: last.shareMs, at: now });
    resume();
  }

  /** Takes up the invitation a leave left, on this page or the one before it. */
  function resume(): void {
    const pending = readPending(Date.now());
    if (!pending || !onWindows()) return;
    generation += 1;
    const current = generation;
    stopWaiting?.();
    clearTimeout(timer);
    timer = setTimeout(() => void prepare(pending, current), SETTLE_MS);
  }

  async function prepare(pending: PendingInvitation, current: number): Promise<void> {
    if (current !== generation || callActivity.active || !mayShowWindow(readHistory())) return;
    const next = await fetchOffer();
    if (current !== generation) return;
    if (!next || !hasWindowFor(pending.kind, next.invitation.gain)) {
      writePending(null);
      return;
    }
    openWhenSeen(pending, next, current);
  }

  // Opening, its animations and the countdown start only in front of the person.
  // Nothing polls meanwhile: the window coming forward or a dialog closing asks again.
  function openWhenSeen(pending: PendingInvitation, next: Offer, current: number): void {
    const dialogs = new MutationObserver(() => check());
    const stopVisibility = onAppVisibilityChange(() => check());
    const stop = () => {
      dialogs.disconnect();
      stopVisibility();
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
      clearTimeout(timer);
      stopWaiting = undefined;
    };
    const check = () => {
      if (current !== generation) {
        stop();
        return;
      }
      dialogs.disconnect();
      if (!isAppVisible() || !document.hasFocus()) return;
      if (otherDialogOpen()) {
        dialogs.observe(document.body, {
          subtree: true,
          childList: true,
          attributeFilter: ['role', 'aria-modal']
        });
        return;
      }
      stop();
      show(pending, next);
    };
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    stopWaiting = stop;
    timer = setTimeout(
      () => {
        stop();
        writePending(null);
      },
      pending.at + PENDING_TTL_MS - Date.now()
    );
    check();
  }

  function show(pending: PendingInvitation, next: Offer): void {
    const history = readHistory();
    if (!mayShowWindow(history)) return;
    writePending(null);
    writeHistory({ ...history, shown: true });
    offer.value = next;
    call.value = pending;
    origin.value = 'invitation';
    open(!history.shown);
  }

  function open(hold: boolean): void {
    clearTimeout(holdTimer);
    held.value = hold;
    if (hold) holdTimer = setTimeout(() => (held.value = false), HOLD_MS);
    view.value = 'invitation';
  }

  function refusalToast(message: string, previous: History, again: () => void): void {
    const id = toasts.pushToast(message, {
      actions: [
        {
          label: t('Вернуть'),
          onClick: () => {
            toasts.dismissToast(id);
            writeHistory(previous);
            if (!callActivity.active) again();
          }
        }
      ]
    });
  }

  function refuse(again: () => void): void {
    const previous = readHistory();
    const next = refused(previous, Date.now());
    writeHistory(next);
    const message = next.refusals === 1 ? t('Напомним не раньше чем через месяц') : t('Больше не будем напоминать');
    refusalToast(message, previous, again);
  }

  /** «Не сейчас», the cross or Escape of the invitation. */
  function decline(): void {
    if (held.value || view.value === null) return;
    view.value = null;
    refuse(() => open(false));
  }

  /** The cross or Escape of the comparison windows. */
  function close(): void {
    if (view.value === null) return;
    const last = view.value;
    if (origin.value === 'card') view.value = null;
    else {
      view.value = null;
      refuse(() => (view.value = last));
    }
  }

  function showComparison(): void {
    const state = offer.value?.comparison?.state;
    if (state === 'ready') view.value = 'compare';
    else if (state === 'collecting') view.value = 'collecting';
  }

  async function showHow(): Promise<void> {
    view.value = 'how';
    try {
      const value: unknown = await window.voiceRoomDesktopLoad?.hardware?.();
      if (isRecord(value) && typeof value.cpu === 'string' && typeof value.memoryGb === 'number') {
        hardware.value = { cpu: value.cpu, memoryGb: value.memoryGb };
      }
    } catch {
      // The block stays hidden.
    }
  }

  function download(from: Offer | null = offer.value): void {
    const url = from && downloadUrl(from.invitation);
    if (!url) return;
    writeHistory({ ...readHistory(), downloaded: true });
    view.value = null;
    card.value = null;
    triggerDesktopDownload(url);
    toasts.pushToast(t('VoiceRoom R скачивается'));
  }

  /** The home screen's card, a month after the first no. */
  async function loadCard(): Promise<void> {
    if (!onWindows() || !mayShowCard(readHistory(), Date.now())) return;
    const next = await fetchOffer();
    if (next && mayShowCard(readHistory(), Date.now())) card.value = next;
  }

  function dismissCard(): void {
    const shown = card.value;
    card.value = null;
    refuse(() => (card.value = shown));
  }

  function compareFromCard(): void {
    if (!card.value) return;
    offer.value = card.value;
    origin.value = 'card';
    showComparison();
  }

  return {
    view,
    origin,
    offer,
    call,
    held,
    card,
    hardware,
    comparable,
    interrupt,
    callStarted,
    sharingChanged,
    callEnded,
    callLeft,
    resume,
    decline,
    close,
    showComparison,
    showHow,
    download,
    loadCard,
    dismissCard,
    compareFromCard
  };
});
