/** Puts the people of a scenario into the room the way the call engine would, at a given moment. */
import { useCallPageStore } from '@voiceroom/call/engine/core/call-page.store';
import { state } from '@voiceroom/call/engine/core/room-runtime.store';
import { useScreenUiStore } from '@voiceroom/call/engine/core/screen-ui.store';
import type { Participant } from '@voiceroom/call/engine/core/types';
import { useVoiceSessionStore } from '@voiceroom/call/engine/core/voice-session.store';
import { createInitialRoomState } from '@voiceroom/call/engine/model/room-state';
import { useRoomUiStore } from '@/features/room/room-ui.store';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import { emptyHats, type FrameEnv } from './frame-env';
import type { FakeMedia } from './fake-media';
import { hatMoment, joinMoment, othersOf, colorOf, viewerOf, type Person } from './scenario';
import { frameTime, newYearAtFor } from './time';

export interface World {
  /** A room in a call as the page opens it, before anyone is in it. */
  open(): void;
  /** Who is here and which hats the viewer has at `t`. */
  apply(t: number): void;
}

export function createWorld(env: FrameEnv, media: FakeMedia): World {
  const { scenario } = env;
  const viewer = viewerOf(scenario);
  const others = othersOf(scenario);
  const people = new Map<string, Participant>();

  function make(person: Person, index: number): Participant {
    const isLocal = person.key === viewer.key;
    const cameras = scenario.call === 'cameras' && index < 3;
    const sharing = scenario.call === 'screen' && person.key === 'max';
    return {
      accountUserId: person.account ? person.key : '',
      analyser: null,
      audioElements: new Map(),
      avatarAccent: '',
      avatarColorKey: colorOf(person.name),
      avatarUrl: '',
      camera: cameras,
      cameraStream: cameras ? media.camera(isLocal ? '' : person.name, (index * 85 + 200) % 360) : null,
      deafened: false,
      hat: null,
      hatDrop: false,
      id: person.key,
      isLocal,
      joinedAt: frameTime(joinMoment(scenario, person.key), env.zone) + index,
      livekitParticipant: null,
      connectionQuality: 'excellent',
      meter: null,
      meterData: null,
      muted: index === 2,
      newYearAt: person.zone ? newYearAtFor(person.zone, env.zone) : null,
      speaking: false,
      voiceDetected: false,
      speakingHoldUntil: 0,
      statusLabel: '',
      name: person.name,
      micReceiver: null,
      screen: sharing,
      screenAuthoritative: sharing ? true : null,
      screenAudio: false,
      screenProfileId: '',
      screenStream: sharing ? media.screen() : null,
      screenStreamId: '',
      serverMuted: false,
      stream: null,
      viewedScreenPeerId: '',
      voiceIssue: ''
    };
  }

  function participantOf(person: Person, index: number): Participant {
    let made = people.get(person.key);
    if (!made) {
      made = make(person, index);
      people.set(person.key, made);
    }
    return made;
  }

  function open(): void {
    people.clear();
    Object.assign(state, createInitialRoomState(), {
      roomId: 'newyear-dev',
      roomName: 'Новогодняя комната',
      roomRoute: true,
      peerId: viewer.key,
      serverConnection: 'connected',
      voiceConnection: 'connected'
    });
    env.hats = emptyHats();
    // The call engine hides the summary on start; with its row left in, the tiles shrink without end.
    useCallPageStore().$patch({ screen: 'room', stageSummary: 'hidden' });
  }

  function apply(t: number): void {
    const here = (person: Person) => joinMoment(scenario, person.key) <= t;
    const joined = here(viewer);
    if (joined && !state.self) {
      state.self = participantOf(viewer, 0);
      state.joined = true;
      // The call's length counts on the real clock.
      useVoiceSessionStore().roomActiveSince = Date.now() - 12 * 60_000;
      if (scenario.call === 'cameras') state.localCameraStream = state.self.cameraStream;
      if (scenario.call === 'chat') useRoomUiStore().openChat();
      const sharer = scenario.call === 'screen' && others[0] ? participantOf(others[0], 1) : null;
      if (sharer?.screenStream) {
        state.viewedScreenPeerId = sharer.id;
        const screen = useScreenUiStore();
        screen.activeStream = sharer.screenStream;
        screen.stageVisible = true;
        useCallPageStore().screenView = true;
      }
    }
    others.forEach((person, index) => {
      if (here(person) && !state.peers.has(person.key)) state.peers.set(person.key, participantOf(person, index + 1));
    });

    const granted = hatMoment(scenario);
    const earned: typeof env.hats.earned = granted !== null && t >= granted ? ['midnight'] : [];
    // A new object each time: the greeting's store wakes up and reads the clock again.
    env.hats = { ...env.hats, earned };
    if (viewer.account) useMyHatsStore().hats = env.hats;
    // A guest has no hats; the same wake-up goes through an answer that holds none.
    else useMyHatsStore().hats = emptyHats();
  }

  return { open, apply };
}
