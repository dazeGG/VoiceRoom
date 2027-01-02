import { isRecord } from '@voiceroom/shared/guards';
import type { Pinia } from 'pinia';
import type { Router } from 'vue-router';
import { addRoomByCode, fetchOwnedRooms, type AuthUser } from '@/api/auth';
import { useSessionStore } from '@/features/auth/session.store';
import { useCallFeedbackStore } from '@/features/call-feedback/call-feedback.store';
import { useRBetaStore } from '@/features/r-beta/r-beta.store';
import { guestBrowserId } from '@/entities/room/guest-id';
import { getDesktopBoundaryPolicy } from '@/platform/desktop-boundary';
import { appWindowState, isAppVisible, onAppVisibilityChange } from '@/platform/app-visibility';
import { markInAppRoomNavigation } from '@/platform/open-in-app';
import { APP_HOME } from '@/shared/app-home';
import { displayNameOf } from '@/shared/utils/display-name';
import {
  createLogger,
  errorContext,
  installGlobalErrorCapture,
  reportClientLogs,
  reportVoiceJoinOutcome
} from '@/shared/log';
import type { CallIdentity, CallPorts, EntryIdentity } from '@voiceroom/call/engine/ports';

import { createRoom } from '@/api/rooms';
import { useRoomMembershipStore } from '@/entities/room/room-membership.store';
import { voiceAssets } from '@/shared/media/voice-assets';
import { markInstallEarned } from '@/shared/install-offer';
import { readStorage, removeStorage, writeStorage } from '@/shared/storage';
import { useCallActivityStore } from '@/shared/call-activity.store';
import { usePlaybackPolicyStore } from '@/shared/audio/playback-policy.store';
import { getStoredPeerSession, rotateStoredPeerSession } from './web-peer-session';
import { webCallDesktop } from './web-call-desktop';
import { webCallTransport } from './web-call-transport';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import { useLeaveScreenStore } from '../leave-screen.store';
import { useParticipantContextUiStore } from '../participant-context-ui.store';

// main.ts installs this adapter, so everything imported here lands in the first
// chunk of every page. Room modules load lazily, where only a room needs them.

const log = createLogger('room');

function identityOf(user: AuthUser | null, pinia: Pinia): CallIdentity {
  if (!user) {
    return {
      kind: 'guest',
      profile: null,
      // Read the browser id only when the caller actually needs a report id.
      get feedbackGuestId() {
        return guestBrowserId();
      }
    };
  }
  return {
    kind: 'account',
    profile: {
      displayName: displayNameOf(user),
      avatarAccent: user.avatarAccent || '',
      avatarColorKey: user.avatarColorKey || '',
      avatarUrl: user.avatarUrl || '',
      hat: useMyHatsStore(pinia).shownHat
    }
  };
}

/** Captures this application's Pinia; importing the adapter never acquires stores. */
export function createWebCallPorts(pinia: Pinia, router?: Router): CallPorts {
  return {
    storage: { read: readStorage, write: writeStorage, remove: removeStorage },
    transport: webCallTransport,
    assets: voiceAssets,
    diagnostics: {
      logger: createLogger,
      report: reportClientLogs,
      reportJoinOutcome: reportVoiceJoinOutcome,
      installGlobalErrorCapture,
      buildVersion: () => import.meta.env.VITE_APP_VERSION || 'unknown'
    },
    mediaPolicy: { camera: true },
    identity: {
      credentials: getStoredPeerSession,
      rotateCredentials: rotateStoredPeerSession,
      current: () => identityOf(useSessionStore(pinia).user, pinia),
      knownEntry({ embedded }) {
        const session = useSessionStore(pinia);
        if (!embedded || !session.user) return null;
        const context = session.context();
        return { identity: identityOf(session.user, pinia), isCurrent: () => session.isCurrent(context) };
      },
      async verifyEntry(): Promise<EntryIdentity> {
        const session = useSessionStore(pinia);
        const result = await session.verifySession();
        if (!result.applied) return { identity: identityOf(null, pinia), isCurrent: () => false };
        return { identity: identityOf(result.user, pinia), isCurrent: () => session.isCurrent(result.context) };
      }
    },
    host: {
      createRoom: () => createRoom({ button: 'room_start' }),
      isDeletingRoom: () => {
        const settings: unknown = pinia.state.value['room-settings'];
        return isRecord(settings) && settings.deleting === true;
      },
      closeParticipantMenu: (peerId) => useParticipantContextUiStore(pinia).closeParticipantContextMenu(peerId),
      showLeaveScreen: (input) => useLeaveScreenStore(pinia).openLeaveScreen(input),
      setCallActive: (active) => {
        const activity = useCallActivityStore(pinia);
        // Every call, in a room or with a friend, ends here.
        if (activity.active && !active) markInstallEarned();
        activity.active = active;
      },
      leaveMembership: (roomId) => useRoomMembershipStore(pinia).leaveActiveRoomMembership(roomId),
      suppressCuePlayback: () => usePlaybackPolicyStore(pinia).isDoNotDisturbPlaybackSuppressed(),
      entered({ roomId, isStatic, isCurrent, roomsChanged }) {
        // Keep bookmark and owner lookup independent and nonblocking, in that order.
        if (isCurrent() && roomId && isStatic) {
          void addRoomByCode(roomId)
            .then(() => {
              if (isCurrent()) roomsChanged();
            })
            .catch((error: unknown) => log.debug('room auto-save skipped', errorContext(error)));
        }
        if (!isCurrent()) return;
        // Settings/delete UI is owner-only; nothing in a join waits for the answer.
        void Promise.all([fetchOwnedRooms(), import('../room-settings.store')])
          .then(([owned, { useRoomSettingsStore }]) => {
            if (!isCurrent()) return;
            useRoomSettingsStore(pinia).isOwner = owned.some(
              (room) => room.roomId === roomId && room.relationship === 'owner'
            );
          })
          .catch((error: unknown) => log.warn('failed to resolve room ownership', errorContext(error)));
      }
    },
    feedback: {
      recordPoll: (poll) => useCallFeedbackStore(pinia).recordPoll(poll),
      drop: () => useCallFeedbackStore(pinia).dropCallFeedback(),
      finished: (call) => useCallFeedbackStore(pinia).noteCallFinished(call),
      offer: () => {
        const feedback = useCallFeedbackStore(pinia);
        feedback.offerCallFeedback();
        useRBetaStore(pinia).callLeft(feedback.call !== null);
      }
    },
    platform: {
      policy: getDesktopBoundaryPolicy,
      isVisible: isAppVisible,
      windowState: appWindowState,
      onVisibilityChange: onAppVisibilityChange,
      prepareRoomNavigation: markInAppRoomNavigation,
      navigateToRoom: (roomId, method) => {
        const path = `/r/${encodeURIComponent(roomId)}`;
        if (method === 'assign') window.location.assign(path);
        else window.location.href = path;
      },
      goHome: () => {
        if (router && useCallFeedbackStore(pinia).hasContext) {
          // Keep the opt-in evidence in memory while the lobby opens.
          void router.push(APP_HOME).catch(() => {
            window.location.href = APP_HOME;
          });
          return;
        }
        window.location.href = APP_HOME;
      },
      forceRelay: () => new URLSearchParams(window.location.search).get('forceRelay') === '1',
      traceLiveKit: () => ['localhost', '127.0.0.1', '::1'].includes(window.location.hostname),
      desktop: webCallDesktop
    }
  };
}
