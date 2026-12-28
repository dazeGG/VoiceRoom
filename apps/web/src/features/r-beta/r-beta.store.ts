// The invitation to the closed test of VoiceRoom R. A call the person left may
// queue it; it opens only once somebody can see it and nothing else is in the
// way, and anything more urgent (a call, a ring, a room) puts it away without
// counting as a no.

import { OFFICIAL_ACCOUNT_ID } from '@voiceroom/shared/official-account';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { ApiError } from '@/api/client';
import { sendDirectMessage } from '@/api/dm';
import { fetchRBetaInvitation } from '@/api/r-beta';
import { useSessionStore } from '@/features/auth/session.store';
import { useToastsStore } from '@/features/home/model/toasts.store';
import { isAppVisible, onAppVisibilityChange } from '@/platform/app-visibility';
import { readDesktopRuntime } from '@/platform/desktop-system';
import { useCallActivityStore } from '@/shared/call-activity.store';
import { t } from '@/shared/i18n';
import { newId } from '@/shared/new-id';
import { HOLD_MS, invites, isWindows, mayShowCard, mayShowWindow, refused, type FinishedCall } from './r-beta';
import {
  hasApplied,
  PENDING_TTL_MS,
  readHistory,
  readPending,
  rememberApplied,
  readLink,
  writeHistory,
  writeLink,
  writePending,
  type PendingInvitation
} from './r-beta-storage';

/** A leave is followed by the page it leads to and, sometimes, by «Как прошёл звонок?». */
const SETTLE_MS = 1500;
/** A call noted longer ago than this did not end with this leave. */
const FINISHED_TTL_MS = 10_000;

const onWindows = () => typeof navigator !== 'undefined' && isWindows(navigator.userAgent);

/** A dialog that would be covered; popovers and inline panels are not modal. */
const otherDialogOpen = () =>
  Boolean(document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"]'));

/** Whether the server has a place in the test for this person; null when it did not answer. */
async function mayApply(): Promise<boolean | null> {
  try {
    return (await fetchRBetaInvitation()).apply;
  } catch {
    // No answer is the same as no endpoint: nothing to show and nothing to report.
    return null;
  }
}

export const useRBetaStore = defineStore('r-beta', () => {
  const callActivity = useCallActivityStore();
  const session = useSessionStore();
  const toasts = useToastsStore();

  const view = ref<'invitation' | 'form' | null>(null);
  /** Where the form was opened from: closing one that came from the window is a no. */
  const origin = ref<'invitation' | 'card' | 'link'>('invitation');
  /** The window and the card speak differently in the Windows app and in a browser. */
  const desktopApp = ref(false);
  const held = ref(false);
  const card = ref(false);
  const sending = ref(false);
  const error = ref('');

  let started: { at: number; shareMs: number; shareSince: number | null } | null = null;
  let finished: (FinishedCall & { at: number }) | null = null;
  /** A hang-up reported before the call itself is torn down, as a direct call's is. */
  let leftAt = 0;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  let stopWaiting: (() => void) | undefined;
  /** The last message tried: sending the same words again is the same message. */
  let outgoing: { userId: string; text: string; key: string } | null = null;
  const followingLink = ref(false);
  /** Our window is open, or a link is about to open the form: the lobby's announcements wait. */
  const busy = computed(() => view.value !== null || followingLink.value);

  /** The signed-in account that has not applied from this browser. */
  function applicant(): string | null {
    const userId = session.user?.id;
    return userId && !hasApplied(userId) ? userId : null;
  }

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
    if (!invites(last) || !applicant() || !mayShowWindow(readHistory())) return;
    writePending({ at: now });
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
    // Without an account yet the invitation stays: the host asks again once there is one.
    if (current !== generation || callActivity.active || !applicant() || !mayShowWindow(readHistory())) return;
    const apply = await mayApply();
    if (current !== generation) return;
    if (!apply) {
      writePending(null);
      return;
    }
    openWhenSeen(pending, current);
  }

  // Opening, its animations and the countdown start only in front of the person.
  // Nothing polls meanwhile: the window coming forward or a dialog closing asks again.
  function openWhenSeen(pending: PendingInvitation, current: number): void {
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
      show();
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

  function show(): void {
    const history = readHistory();
    if (!applicant() || !mayShowWindow(history)) return;
    writePending(null);
    writeHistory({ ...history, shown: true });
    desktopApp.value = readDesktopRuntime()?.isDesktop === true;
    open(!history.shown);
  }

  function open(hold: boolean): void {
    clearTimeout(holdTimer);
    held.value = hold;
    if (hold) holdTimer = setTimeout(() => (held.value = false), HOLD_MS);
    view.value = 'invitation';
  }

  function refuse(again: () => void): void {
    const previous = readHistory();
    const next = refused(previous, Date.now());
    writeHistory(next);
    const message = next.refusals === 1 ? t('Напомним не раньше чем через месяц') : t('Больше не будем напоминать');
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

  /** «Не сейчас», the cross or Escape of the invitation. */
  function decline(): void {
    if (held.value || view.value !== 'invitation') return;
    view.value = null;
    refuse(() => open(false));
  }

  function openForm(from: 'invitation' | 'card' | 'link'): void {
    clearTimeout(holdTimer);
    held.value = false;
    origin.value = from;
    error.value = '';
    view.value = 'form';
  }

  /** The cross or Escape of the form. */
  function closeForm(): void {
    if (view.value !== 'form') return;
    view.value = null;
    if (origin.value === 'invitation') refuse(() => (view.value = 'form'));
  }

  /**
   * Posts the application as the person's own message to VoiceRoom. True when it
   * went through and the form was still there, so that the chat should open.
   */
  async function send(text: string): Promise<boolean> {
    const userId = session.user?.id;
    if (!userId || sending.value) return false;
    if (outgoing?.userId !== userId || outgoing.text !== text) outgoing = { userId, text, key: newId() };
    const current = generation;
    sending.value = true;
    error.value = '';
    try {
      await sendDirectMessage(OFFICIAL_ACCOUNT_ID, text, [], undefined, outgoing.key);
    } catch (failure) {
      error.value = failure instanceof ApiError ? failure.message : t('Не удалось отправить заявку');
      return false;
    } finally {
      sending.value = false;
    }
    rememberApplied(userId);
    card.value = false;
    if (current !== generation || view.value !== 'form') return false;
    view.value = null;
    return true;
  }

  /** `?r-test` was opened: the person asked for the form, perhaps before signing in. */
  function askByLink(): void {
    writeLink(Date.now());
  }

  /**
   * Opens the form a link asked for, once somebody is signed in. Refusals do not
   * matter here. True when this account applied already, so that the chat should open.
   */
  async function followLink(): Promise<boolean> {
    const userId = session.user?.id;
    if (!userId || followingLink.value || !readLink(Date.now())) return false;
    if (hasApplied(userId)) {
      writeLink(null);
      return true;
    }
    followingLink.value = true;
    const apply = await mayApply();
    followingLink.value = false;
    // Without an answer the wish stays for the next page, until it grows old.
    if (apply === null || session.user?.id !== userId) return false;
    writeLink(null);
    if (apply) {
      // Whatever a call left waiting gives way to what the person asked for.
      interrupt();
      openForm('link');
    }
    return false;
  }

  /** The home screen's card, a month after the first no. */
  async function loadCard(): Promise<void> {
    card.value = false;
    const userId = applicant();
    if (!userId || !onWindows() || !mayShowCard(readHistory(), Date.now())) return;
    const apply = await mayApply();
    if (!apply || applicant() !== userId || !mayShowCard(readHistory(), Date.now())) return;
    desktopApp.value = readDesktopRuntime()?.isDesktop === true;
    card.value = true;
  }

  function dismissCard(): void {
    card.value = false;
    refuse(() => (card.value = true));
  }

  return {
    busy,
    view,
    origin,
    desktopApp,
    held,
    card,
    sending,
    error,
    interrupt,
    callStarted,
    sharingChanged,
    callEnded,
    callLeft,
    resume,
    decline,
    openForm,
    closeForm,
    send,
    loadCard,
    dismissCard,
    askByLink,
    followLink
  };
});
