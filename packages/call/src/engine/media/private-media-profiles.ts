import type { NativeVoiceMediaSource } from '@voiceroom/shared/contracts/admission';
import { isArray, isOneOf, isRecord } from '@voiceroom/shared/guards';
import { DEFAULT_SCREEN_PROFILE_ID } from '../core/config';
import {
  cameraPublishOptions,
  cameraVideoConstraints,
  createSourceScreenProfile,
  getPreferredCameraVideoCodec,
  getScreenProfile,
  screenAudioPublishOptions,
  screenPublishOptions,
  screenVideoConstraints
} from './profiles';

export type PrivateMediaIntent = { sources: NativeVoiceMediaSource[]; screenProfileId?: string };
const allowedSources = ['camera', 'screen_share', 'screen_share_audio'] as const;
const screenPreset = /^(balanced|high|source)-(5|15|30|60)$/;

/** Recheck the portal's control payload in the trusted process. */
export function parseIntent(value: unknown): PrivateMediaIntent | undefined {
  if (!isRecord(value)) return;
  const { sources, screenProfileId } = value;
  if (Object.keys(value).some((key) => key !== 'sources' && key !== 'screenProfileId')) return;
  if (!isArray(sources) || sources.length > allowedSources.length) return;
  const requested: NativeVoiceMediaSource[] = [];
  for (const source of sources) {
    if (!isOneOf(allowedSources, source) || requested.includes(source)) return;
    requested.push(source);
  }
  if (!requested.includes('screen_share')) {
    if (screenProfileId !== undefined || requested.includes('screen_share_audio')) return;
    return { sources: requested };
  }
  if (typeof screenProfileId !== 'string' || !screenPreset.test(screenProfileId)) return;
  return { sources: requested, screenProfileId };
}

function screenProfile(id = DEFAULT_SCREEN_PROFILE_ID) {
  if (!screenPreset.test(id)) throw Error('private-media-profile');
  return getScreenProfile(id);
}

export function captureConstraints(source: 'camera' | 'screen_share', screenProfileId?: string): MediaTrackConstraints {
  if (source === 'camera') return cameraVideoConstraints();
  if (source === 'screen_share') return screenVideoConstraints(screenProfile(screenProfileId));
  throw Error('private-media-source');
}

export function publishOptions(
  sdk: Parameters<typeof screenPublishOptions>[0],
  source: NativeVoiceMediaSource,
  track: MediaStreamTrack,
  screenProfileId?: string,
  sender?: Pick<typeof RTCRtpSender, 'getCapabilities'>
) {
  if (source === 'camera' && track.kind === 'video')
    return cameraPublishOptions(sdk, getPreferredCameraVideoCodec(sender));
  if (source === 'screen_share_audio' && track.kind === 'audio') return screenAudioPublishOptions(sdk);
  if (source === 'screen_share' && track.kind === 'video') {
    const profile = createSourceScreenProfile(screenProfile(screenProfileId), track);
    return { ...screenPublishOptions(sdk, profile, sender), name: 'screen' };
  }
  throw Error('private-media-source');
}

/** Keep the existing capture and report whether Chromium applied the preset. */
export async function applyScreenProfile(track: MediaStreamTrack, screenProfileId: string): Promise<boolean> {
  const profile = screenProfile(screenProfileId);
  if (track.kind !== 'video' || track.readyState !== 'live') return false;
  try {
    await track.applyConstraints(screenVideoConstraints(profile));
  } catch {
    return false;
  }
  if (track.readyState !== 'live') return false;
  track.contentHint = profile.contentHint;
  return true;
}
