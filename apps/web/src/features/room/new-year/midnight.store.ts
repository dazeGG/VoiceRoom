import { computed, effectScope, ref, shallowRef, watch } from 'vue';
import { defineStore } from 'pinia';
import { isRoomEmbedded } from '@voiceroom/call/engine/core/embed';
import { useCallPageStore } from '@voiceroom/call/engine/core/call-page.store';
import { useParticipantsUiStore } from '@voiceroom/call/engine/core/participants-ui.store';
import { state as roomClientState } from '@voiceroom/call/engine/core/room-runtime.store';
import type { Participant } from '@voiceroom/call/engine/core/types';
import { getNotificationVolumeMultiplier } from '@voiceroom/call/engine/core/settings';
import { NEW_YEAR_TRACK_TAIL, playNewYearTrack, preloadNewYearTrack } from '@voiceroom/call/engine/media/cues';
import { showToast } from '@voiceroom/call/engine/ui/toast';
import { decorMotionEnabled } from '@voiceroom/ui-kit/decor-motion';
import { useGuestTryOnStore } from '@/entities/hats/guest-try-on.store';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import { useSessionStore } from '@/features/auth/session.store';
import { isAppVisible, onAppVisibilityChange } from '@/platform/app-visibility';
import { t } from '@/shared/i18n';
import { seasonNow } from '@/shared/season/clock';
import { GOAT_CUE_SECONDS, preloadGoat } from '@/shared/season/goat-assets';
import {
  MAX_TIMER_MS,
  MIDNIGHT_BANNER_MS,
  NEW_YEAR_NIGHT_MS,
  isMidnightForced,
  newYearMidnight
} from '@/shared/season/midnight';
import { readStorage, writeStorage } from '@/shared/storage';
import { useMobileCallUiStore } from '../mobile-call-ui.store';
import { useRoomUiStore } from '../room-ui.store';
import { othersSentence, togetherSentence, type Guest } from './midnight-copy';

export type MidnightPhase = 'idle' | 'count' | 'greeting' | 'banner';
export type MidnightHat = 'none' | 'waiting' | 'ready' | 'worn' | 'guest';
export type MidnightReason = 'midnight' | 'joinedLater' | 'day';

/** The timestamp of the midnight this browser was in a call for. */
export const MET_STORAGE_KEY = 'voiceroom.newYearMet';
/** Per account: the hat card was seen or closed, so it does not come again. */
export const HAT_SEEN_STORAGE_PREFIX = 'voiceroom.newYearHatSeen.';
/** The 1 January card for a guest shows once per browser. */
export const DAY_CARD_STORAGE_KEY = 'voiceroom.newYearDayCard';

/** How loud the greeting is, 0 to 100, on top of the volume of all sounds. */
export const VOLUME_STORAGE_KEY = 'voiceroom.newYearVolume';

export const COUNTDOWN_MS = 10_000;
/** The greeting goes on until it is closed; one that everybody left alone folds after this long. */
export const GREETING_MS = 10 * 60_000;
/** A guest who joins in the day came to talk: the card of 1 January does not keep the room covered. */
const DAY_CARD_MS = 7_000;
/** Over cameras and a shared screen the salute flies only this long: people want to see each other. */
export const SKY_MS = 20_000;
export const HAT_WAIT_MS = 2 * 60_000;
/** After the pointer or focus leaves a greeting that was due to go, it stays this much longer. */
const RELEASE_GRACE_MS = 2_000;
/** A pointer that merely rests on the card must not keep the tiles covered: past this the greeting folds anyway. */
export const HOLD_LIMIT_MS = 15_000;
/** Below this the scene does not fit between the top bar and the dock: the countdown or the hat card is cut off. */
const SHORT_SCREEN = '(max-height: 660px)';
/** Everyone in a zone shares one midnight: each browser fetches the goat at its own moment, 1 to 10 minutes before. */
const PRELOAD_MS = 60_000 + Math.random() * 9 * 60_000;
/** The grant is announced once; whoever missed it asks for the hats again at these moments of the wait. */
const HAT_REFRESH_MS = [70_000, 100_000].map((delay) => delay + Math.random() * 10_000);
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** More people than this and the row is cut, so whoever speaks goes first. */
const ROW_CUT = 12;

function storedVolume(): number {
  const parsed = Number.parseInt(readStorage(VOLUME_STORAGE_KEY) ?? '', 10);
  return Number.isFinite(parsed) ? Math.min(100, Math.max(0, parsed)) : 100;
}

const keyOf = (participant: Participant): string => participant.accountUserId || participant.id;

export const useMidnightStore = defineStore('midnight', () => {
  const session = useSessionStore();
  const tryOn = useGuestTryOnStore();
  const myHats = useMyHatsStore();
  const participantsUi = useParticipantsUiStore();
  const callPage = useCallPageStore();
  const mobileCall = useMobileCallUiStore();
  const roomUi = useRoomUiStore();

  const phase = ref<MidnightPhase>('idle');
  const reason = ref<MidnightReason>('midnight');
  const secondsLeft = ref(10);
  /** The clock as of the last wake-up; the timer in the top bar is drawn from it. */
  const now = ref(0);
  const target = ref(newYearMidnight());
  /** Who was in the call at midnight. */
  const witnesses = shallowRef(new Map<string, Guest>());
  const celebrated = ref(false);
  const hatExpired = ref(false);
  const reducedMotion = ref(false);
  const shortScreen = ref(false);
  const volume = ref(storedVolume());
  const still = computed(() => reducedMotion.value || !decorMotionEnabled.value);

  // Plain bookkeeping of the schedule: nothing renders from it.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let presentRoom = '';
  let armed = false;
  let skipScene = false;
  let held = false;
  let preloaded = false;
  let trackReady = false;
  /** What the sound comes back to after the button silenced it. */
  let loudBefore = 100;
  /** The sound of the countdown and the greeting, until it is cut short. */
  let track: AbortController | undefined;
  let greetingFrom = 0;
  let greetingEnds = 0;
  let greetingLatest = 0;
  /** 0 while nobody has seen the banner yet: its ten minutes start with the first look. */
  let bannerEnds = 0;
  let hatDeadline = 0;
  let hatChecks: number[] = [];
  /** The room page is on screen: in the lobby it stays mounted, but nobody sees it. */
  let isShown = (): boolean => true;

  const guest = computed(() => session.loaded && !session.user);
  const worn = computed(() => myHats.hats?.worn === 'midnight');
  const earned = computed(() => myHats.hats?.earned.includes('midnight') ?? false);
  const hatState = computed<MidnightHat>(() => {
    // An embedded room offers no account, so there is nothing to show a guest about the hat.
    if (guest.value) return isRoomEmbedded() ? 'none' : 'guest';
    if (worn.value) return 'worn';
    if (earned.value) return 'ready';
    return hatExpired.value ? 'none' : 'waiting';
  });
  const hat = computed<MidnightHat>(() =>
    phase.value === 'idle' || phase.value === 'count' ? 'none' : hatState.value
  );

  const everyone = computed(() => participantsUi.getSortedParticipants());
  /** My own midnight as the server has it; the local one until it says. */
  const myMidnight = computed(() => roomClientState.self?.newYearAt ?? newYearMidnight());

  function isTogether(participant: Participant): boolean {
    if (!celebrated.value) return false;
    if (participant.isLocal) return true;
    return witnesses.value.has(keyOf(participant)) && participant.newYearAt === myMidnight.value;
  }

  const people = computed(() => {
    const list = everyone.value.map((participant) => ({
      id: participant.id,
      participant,
      together: isTogether(participant)
    }));
    if (list.length <= ROW_CUT) return list;
    return list.sort((a, b) => Number(b.participant.speaking) - Number(a.participant.speaking));
  });

  const togetherText = computed(() => {
    if (reason.value === 'day' || !celebrated.value) return '';
    const current = new Map(everyone.value.map((participant) => [keyOf(participant), participant]));
    const names: string[] = [];
    for (const [key, seen] of witnesses.value) {
      const person = current.get(key) ?? seen;
      if (!person.isLocal && person.newYearAt === myMidnight.value) names.push(person.name);
    }
    return togetherSentence(names);
  });
  const goatText = computed(() => t('Впереди год Огненной Козы.'));
  const text = computed(() => {
    if (reason.value === 'day') return `${t('Спасибо, что вы с нами.')} ${goatText.value}`;
    if (!togetherText.value) return goatText.value;
    const others = everyone.value.filter((participant) => !participant.isLocal);
    return [togetherText.value, othersSentence(others, myMidnight.value, now.value), goatText.value]
      .filter(Boolean)
      .join(' ');
  });
  /** The one line of the strip. */
  const shortText = computed(() => togetherText.value || text.value);

  const hasVideo = computed(
    () =>
      callPage.screenView ||
      roomClientState.localScreenStream ||
      roomClientState.screenStarting ||
      roomClientState.localCameraStream ||
      everyone.value.some((participant) => participant.camera || participant.cameraStream || participant.screen)
  );
  const layout = computed<'scene' | 'strip'>(() => {
    const phoneChat = mobileCall.enabled && roomUi.chatOpen;
    return hasVideo.value || phoneChat || shortScreen.value ? 'strip' : 'scene';
  });
  const sceneActive = computed(
    () => (phase.value === 'count' || phase.value === 'greeting') && layout.value === 'scene'
  );
  /** The numerals and the salute over the video, which the strip leaves where it is. */
  const skyActive = computed(
    () =>
      hasVideo.value &&
      (phase.value === 'count' ||
        (phase.value === 'greeting' && reason.value === 'midnight' && now.value < target.value + SKY_MS))
  );
  const guestOffer = computed(() => phase.value === 'banner' && guest.value && !isRoomEmbedded());

  /** «13 ч 42 мин» or «42:08» on 31 December, empty whenever no timer shows. */
  const countdown = computed(() => {
    const left = target.value - now.value;
    if (left <= COUNTDOWN_MS || left > DAY_MS) return '';
    if (left > HOUR_MS) {
      const minutes = Math.floor(left / 60_000);
      return t('{p0} ч {p1} мин', { p0: Math.floor(minutes / 60), p1: String(minutes % 60).padStart(2, '0') });
    }
    const seconds = Math.ceil(left / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  });

  const trackDue = computed(
    () => phase.value === 'count' || (phase.value === 'greeting' && reason.value === 'midnight')
  );
  /** There is something to hear now, so there is a volume to choose. */
  const sounding = computed(
    () =>
      trackDue.value &&
      now.value < target.value + NEW_YEAR_TRACK_TAIL * 1000 &&
      !roomClientState.outputMuted &&
      getNotificationVolumeMultiplier() > 0
  );

  function videoOffset(): number {
    const from = reason.value === 'day' ? greetingFrom : target.value - GOAT_CUE_SECONDS * 1000;
    return (seasonNow().getTime() - from) / 1000;
  }

  /** One recording goes from the countdown to the end of the song; whoever is late hears the rest. */
  function followTrack(): void {
    if (!trackDue.value || track) return;
    track = new AbortController();
    playNewYearTrack(
      () => (seasonNow().getTime() - target.value) / 1000,
      () => volume.value / 100,
      track.signal
    );
  }

  function setVolume(value: number): void {
    volume.value = value;
    writeStorage(VOLUME_STORAGE_KEY, String(value));
  }

  function toggleVolume(): void {
    if (volume.value > 0) {
      loudBefore = volume.value;
      setVolume(0);
    } else setVolume(loudBefore);
  }

  function cutTrack(): void {
    track?.abort();
    track = undefined;
  }

  function seenKey(): string {
    return `${HAT_SEEN_STORAGE_PREFIX}${session.user?.id ?? ''}`;
  }

  function markHatSeen(): void {
    if (session.user) writeStorage(seenKey(), '1');
  }

  function toBanner(at: number): void {
    if (!guest.value && (hatState.value === 'worn' || hatState.value === 'none')) {
      phase.value = 'idle';
      return;
    }
    phase.value = 'banner';
    bannerEnds = isAppVisible() || at >= target.value + NEW_YEAR_NIGHT_MS ? at + MIDNIGHT_BANNER_MS : 0;
  }

  function celebrate(at: number): void {
    armed = false;
    if (at >= target.value + NEW_YEAR_NIGHT_MS) return;
    // Woken after midnight, only those who had joined by then were there for it.
    const late = at > target.value + RELEASE_GRACE_MS;
    witnesses.value = new Map(
      participantsUi
        .getSortedParticipants()
        .filter((participant) => !late || participant.joinedAt <= target.value)
        .map((participant) => [keyOf(participant), participant])
    );
    celebrated.value = true;
    reason.value = 'midnight';
    hatDeadline = at + HAT_WAIT_MS;
    hatChecks = HAT_REFRESH_MS.map((delay) => at + delay);
    if (isShown()) writeStorage(MET_STORAGE_KEY, String(target.value));
    if (skipScene || at >= target.value + GREETING_MS) {
      toBanner(at);
      return;
    }
    greetingFrom = target.value;
    greetingEnds = target.value + GREETING_MS;
    greetingLatest = greetingEnds + HOLD_LIMIT_MS;
    phase.value = 'greeting';
  }

  /** Someone who was not there at midnight: the hat that arrived, or a guest's 1 January card. */
  function arriveLate(at: number): void {
    const midnight = newYearMidnight();
    if (celebrated.value || at < midnight) return;
    if (session.user) {
      if (at >= midnight + NEW_YEAR_NIGHT_MS || !earned.value || worn.value || readStorage(seenKey())) return;
      reason.value = readStorage(MET_STORAGE_KEY) === String(midnight) ? 'midnight' : 'joinedLater';
      markHatSeen();
      toBanner(at);
    } else if (guest.value && !isRoomEmbedded()) {
      if (at < midnight + NEW_YEAR_NIGHT_MS || at >= midnight + DAY_MS || readStorage(DAY_CARD_STORAGE_KEY)) return;
      writeStorage(DAY_CARD_STORAGE_KEY, '1');
      reason.value = 'day';
      greetingFrom = at;
      greetingEnds = at + DAY_CARD_MS;
      greetingLatest = greetingEnds + HOLD_LIMIT_MS;
      phase.value = 'greeting';
    }
  }

  function reset(): void {
    cutTrack();
    presentRoom = '';
    armed = false;
    skipScene = false;
    held = false;
    celebrated.value = false;
    hatExpired.value = false;
    witnesses.value = new Map();
    phase.value = 'idle';
    reason.value = 'midnight';
    target.value = newYearMidnight();
  }

  /** In a room call, which a reconnect does not end. */
  function followPresence(at: number): boolean {
    const room = roomClientState.roomId;
    const rejoining = roomClientState.connecting || roomClientState.voiceRecoveryFailed;
    const joined = roomClientState.joined && !roomClientState.callId;
    if (presentRoom && (presentRoom !== room || !(joined || rejoining))) reset();
    if (!presentRoom && joined) {
      presentRoom = room;
      if (isMidnightForced()) target.value = at + 15_000;
    }
    return presentRoom !== '';
  }

  /** Brings the state up to the clock and returns the moments at which it changes next. */
  function advance(at: number): number[] {
    const wake: number[] = [];
    const present = followPresence(at);
    const midnight = target.value;
    const left = midnight - at;

    // The timer and the countdown are scheduled by the next boundary, never by adding up intervals.
    if (left > DAY_MS) wake.push(midnight - DAY_MS);
    else if (left > HOUR_MS) wake.push(at + (left % 60_000) + 1);
    else if (left > 0) wake.push(midnight - (Math.ceil(left / 1000) - 1) * 1000);
    if (left > COUNTDOWN_MS) wake.push(midnight - COUNTDOWN_MS);

    if (!present) return wake;

    if (left > 0) {
      armed = true;
      if (left > PRELOAD_MS) wake.push(midnight - PRELOAD_MS);
      else {
        if (!trackReady) {
          trackReady = true;
          preloadNewYearTrack();
        }
        if (!preloaded && !still.value) {
          preloaded = true;
          preloadGoat();
        }
      }
      if (left <= COUNTDOWN_MS) {
        secondsLeft.value = Math.ceil(left / 1000);
        reason.value = 'midnight';
        phase.value = skipScene ? 'idle' : 'count';
      }
    } else if (armed) {
      celebrate(at);
    }

    if (celebrated.value && hatState.value === 'waiting') {
      if (at >= hatDeadline) {
        // Not marked as seen: a hat that arrives later still gets its banner on the next visit.
        hatExpired.value = true;
        if (phase.value === 'banner') phase.value = 'idle';
      } else {
        if (hatChecks.some((moment) => moment <= at)) {
          hatChecks = hatChecks.filter((moment) => moment > at);
          void myHats.refresh();
        }
        wake.push(hatDeadline, ...hatChecks);
      }
    }
    if (phase.value === 'greeting') {
      const ends = held ? greetingLatest : greetingEnds;
      if (at >= ends) toBanner(at);
      else wake.push(ends);
    }
    if (phase.value === 'banner') {
      // Put on here or on another device: nothing is left to offer.
      const night = target.value + NEW_YEAR_NIGHT_MS;
      if (!bannerEnds && at < night && isAppVisible()) bannerEnds = at + MIDNIGHT_BANNER_MS;
      if (at >= (bannerEnds || night) || (!guest.value && worn.value)) phase.value = 'idle';
      else wake.push(bannerEnds || night);
    }
    if (phase.value === 'idle' && !armed) arriveLate(at);
    if (trackDue.value) wake.push(midnight + NEW_YEAR_TRACK_TAIL * 1000);
    if (phase.value === 'greeting' && reason.value === 'midnight') wake.push(midnight + SKY_MS);
    if (phase.value === 'greeting') wake.push(held ? greetingLatest : greetingEnds);
    if (phase.value === 'banner') wake.push(bannerEnds);
    const day = newYearMidnight() + NEW_YEAR_NIGHT_MS;
    if (at < day) wake.push(day);

    // The card is on screen with the hat in it.
    const visible = phase.value === 'banner' || (phase.value === 'greeting' && layout.value === 'scene');
    if (visible && isShown() && hatState.value === 'ready') markHatSeen();
    return wake;
  }

  function sync(): void {
    clearTimeout(timer);
    const at = seasonNow().getTime();
    now.value = at;
    const next = Math.min(...advance(at).filter((moment) => moment > at));
    tryOn.setPromptUp(guestOffer.value);
    followTrack();
    if (Number.isFinite(next)) timer = setTimeout(sync, Math.min(next - at, MAX_TIMER_MS));
  }

  function collapse(): void {
    cutTrack();
    if (phase.value === 'count') {
      skipScene = true;
      phase.value = 'idle';
    } else if (phase.value === 'greeting') {
      held = false;
      toBanner(seasonNow().getTime());
    }
    sync();
  }

  function dismiss(): void {
    if (phase.value !== 'banner') {
      collapse();
      return;
    }
    markHatSeen();
    phase.value = 'idle';
    sync();
  }

  function hold(on: boolean): void {
    if (held === on) return;
    held = on;
    if (!on && phase.value === 'greeting') {
      const released = Math.max(greetingEnds, seasonNow().getTime() + RELEASE_GRACE_MS);
      greetingEnds = Math.min(released, greetingLatest);
    }
    sync();
  }

  async function wear(): Promise<void> {
    if (await myHats.wear('midnight')) markHatSeen();
    else if (myHats.failure) showToast(myHats.failure);
    sync();
  }

  function install(shown: () => boolean = () => true): () => void {
    isShown = () => isAppVisible() && shown();
    const media = (query: string) => (typeof matchMedia === 'function' ? matchMedia(query) : null);
    const motion = media('(prefers-reduced-motion: reduce)');
    const height = media(SHORT_SCREEN);
    const followMedia = (): void => {
      reducedMotion.value = motion?.matches ?? false;
      shortScreen.value = height?.matches ?? false;
    };
    followMedia();
    motion?.addEventListener('change', followMedia);
    height?.addEventListener('change', followMedia);
    document.addEventListener('visibilitychange', sync);
    // The desktop app also reports its window in the tray or under a game.
    const stopVisibility = onAppVisibilityChange(sync);
    const scope = effectScope(true);
    scope.run(() => {
      watch(
        [
          () => roomClientState.joined,
          () => roomClientState.connecting,
          () => roomClientState.voiceRecoveryFailed,
          () => roomClientState.roomId,
          () => roomClientState.callId,
          () => session.loaded,
          () => session.user?.id,
          () => myHats.hats
        ],
        sync
      );
    });
    sync();
    return () => {
      scope.stop();
      motion?.removeEventListener('change', followMedia);
      height?.removeEventListener('change', followMedia);
      document.removeEventListener('visibilitychange', sync);
      stopVisibility();
      clearTimeout(timer);
      reset();
      tryOn.setPromptUp(false);
      now.value = 0;
    };
  }

  return {
    phase,
    reason,
    secondsLeft,
    videoOffset,
    hat,
    people,
    text,
    shortText,
    layout,
    sceneActive,
    skyActive,
    countdown,
    still,
    volume,
    sounding,
    setVolume,
    toggleVolume,
    collapse,
    dismiss,
    hold,
    wear,
    guestOffer,
    install
  };
});
