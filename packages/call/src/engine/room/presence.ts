import { privateMediaSources } from '../services/native-private-call';
import { getCallPorts } from '../ports';
import { state } from '../core/room-runtime.store';
import { getDisplayName, persistName } from '../ui/names';
import { isMicrophoneShownMuted } from '../core/microphone-mute';

function hasLocalScreenAudio(): boolean {
  return Boolean(state.localScreenStream?.getAudioTracks().some((track) => track.readyState !== 'ended'));
}

export async function rememberGuestName(name: string): Promise<void> {
  persistName(name);
  if (state.self?.isLocal) state.self.name = name;
  await postState();
}

export function publishGuestAvatar(avatar: string | null, accent: string | null = null): void {
  if (!state.joined || state.self?.accountUserId) return;
  if (state.self?.isLocal) {
    state.self.avatarUrl = avatar ?? '';
    state.self.avatarAccent = avatar ? (accent ?? '') : '';
  }
  getCallPorts().transport.realtime.updatePeer({
    peerId: state.peerId,
    roomId: state.roomId,
    sessionToken: state.sessionToken,
    patch: { guestAvatar: avatar, guestAvatarAccent: accent }
  });
}

export async function postState(): Promise<void> {
  if (!state.joined) return;
  const screen = Boolean(state.localScreenStream) || privateMediaSources.value.includes('screen_share');
  getCallPorts().transport.realtime.updatePeer({
    peerId: state.peerId,
    roomId: state.roomId,
    sessionToken: state.sessionToken,
    patch: {
      camera: Boolean(state.localCameraStream) || privateMediaSources.value.includes('camera'),
      deafened: state.outputMuted,
      muted: isMicrophoneShownMuted(),
      name: getDisplayName(),
      ...(getCallPorts().mediaPolicy.screen !== false && {
        screen,
        screenAudio: hasLocalScreenAudio() || privateMediaSources.value.includes('screen_share_audio'),
        screenProfileId: screen ? state.localScreenProfileId : '',
        screenStreamId: state.localScreenStream?.id || '',
        viewedScreenPeerId: state.self?.viewedScreenPeerId || ''
      })
    }
  });
}
