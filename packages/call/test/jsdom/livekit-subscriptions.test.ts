// What this tab subscribes to in LiveKit: remote voices while the output is
// on, and screen shares only while someone here watches them.

import { expect, test, vi } from 'vitest';
import { defined } from '../../../../apps/web/test/helpers/assert.ts';
import {
  fakeParticipant,
  fakePublication,
  flushMicrotasks,
  loadLiveKitHarness
} from '../../../../apps/web/test/helpers/livekit-harness.ts';

function liveAudioTrack() {
  return {
    mediaStreamTrack: { kind: 'audio', readyState: 'live', id: 'mic-track' },
    mediaStream: { id: 'mic-stream' },
    receiver: { id: 'receiver' }
  };
}

test('a native voice companion does not become a duplicate participant before or after roster sync', async () => {
  const lk = await loadLiveKitHarness({ autoResolveClient: true });
  const canonical = fakeParticipant('peer-canonical', []);
  const identity = `peer-canonical#voice.${'c'.repeat(32)}`;
  const mic = fakePublication('microphone');
  const companion = fakeParticipant(identity, [mic.publication]);

  expect(lk.syncParticipant(companion)).toBeNull();
  expect(lk.syncParticipant(canonical)?.id).toBe(canonical.identity);
  lk.state.serverPeerIds.add(canonical.identity);
  lk.state.serverPeerSyncReady = true;
  expect(lk.syncParticipant(companion)).toBeNull();
  expect([...lk.state.peers.keys()]).toEqual([canonical.identity]);
  expect(mic.calls.subscribed).toEqual([]);
});

test('only the authorized media generation plays audio under the logical roster identity', async () => {
  const lk = await loadLiveKitHarness({ autoResolveClient: true });
  const { applyMediaOwners, advanceMediaOwnersRoom } = await import('../../src/engine/core/media-owners');
  const peerId = 'peer-canonical';
  const oldId = peerId + '#owner.' + '1'.repeat(32);
  const newId = peerId + '#owner.' + '2'.repeat(32);
  const first = fakePublication('microphone');
  const second = fakePublication('microphone');
  lk.syncParticipant(fakeParticipant(oldId, [first.publication]));
  lk.syncParticipant(fakeParticipant(newId, [second.publication]));
  lk.state.serverPeerIds.add(peerId);
  lk.state.serverPeerSyncReady = true;
  expect(
    applyMediaOwners('room', { version: 2, mediaRevision: 11, revision: 1, owners: [{ peerId, identity: oldId }] })
  ).toBe(true);
  expect(lk.service.syncLiveKitParticipantById(peerId)?.id).toBe(peerId);
  expect(first.calls.subscribed).toEqual([true]);
  expect(second.calls.subscribed).toEqual([]);
  expect(
    applyMediaOwners('room', { version: 2, mediaRevision: 11, revision: 2, owners: [{ peerId, identity: newId }] })
  ).toBe(true);
  lk.service.syncLiveKitParticipants();
  expect(first.calls.subscribed).toEqual([true, false]);
  expect(second.calls.subscribed).toEqual([true]);
  expect([...lk.state.peers.keys()]).toEqual([peerId]);
  expect(
    applyMediaOwners('room', { version: 2, mediaRevision: 11, revision: 1, owners: [{ peerId, identity: oldId }] })
  ).toBe(false);
  expect(
    applyMediaOwners('room', {
      version: 2,
      mediaRevision: 11,
      revision: 3,
      owners: [{ peerId: 'other-person', identity: newId }]
    })
  ).toBe(false);
  expect(lk.service.syncLiveKitParticipantById(peerId)?.livekitParticipant?.identity).toBe(newId);
  advanceMediaOwnersRoom('room', 12);
  const canonical = fakePublication('microphone');
  lk.syncParticipant(fakeParticipant(peerId, [canonical.publication]));
  expect(
    applyMediaOwners('room', { version: 2, mediaRevision: 11, revision: 99, owners: [{ peerId, identity: oldId }] })
  ).toBe(false);
  expect(lk.service.syncLiveKitParticipantById(peerId)?.livekitParticipant?.identity).toBe(peerId);
  expect(canonical.calls.subscribed).toContain(true);
});

test('a mapped camera and a separate native microphone share one roster peer across camera retirement', async () => {
  const lk = await loadLiveKitHarness({ autoResolveClient: true });
  const { applyMediaOwners, mediaPeerId } = await import('../../src/engine/core/media-owners');
  const peerId = 'mixed-peer-a';
  const identity = peerId + '#owner.' + '1'.repeat(32);
  const child = peerId + '#media.' + '2'.repeat(32);
  const camera = fakePublication('camera');
  const mic = fakePublication('microphone');
  const wrongMic = fakePublication('microphone');
  const wrongScreen = fakePublication('screen-video');
  const media = fakeParticipant(child, [camera.publication, wrongMic.publication, wrongScreen.publication]);
  const voice = fakeParticipant(identity, [mic.publication]);
  lk.syncParticipant(media);
  lk.syncParticipant(voice);
  expect(
    applyMediaOwners('room', {
      version: 2,
      mediaRevision: 17,
      revision: 1,
      owners: [{ peerId, identity, media: { identity: child, sources: ['camera'] } }]
    })
  ).toBe(true);
  expect(lk.service.syncLiveKitParticipantById(peerId)).toBeNull();
  lk.state.serverPeerIds.add(peerId);
  lk.state.serverPeerSyncReady = true;
  const peer = lk.service.syncLiveKitParticipantById(peerId);
  expect([...lk.state.peers.keys()]).toEqual([peerId]);
  expect(peer?.livekitParticipant?.identity).toBe(identity);
  expect(peer?.livekitMediaParticipant?.identity).toBe(child);
  expect(camera.calls.subscribed).toEqual([true]);
  expect(mic.calls.subscribed).toEqual([true]);
  lk.state.viewedScreenPeerId = peerId;
  lk.service.syncLiveKitVoiceSubscriptions();
  lk.service.syncLiveKitScreenSubscriptions(peer);
  await flushMicrotasks();
  expect(wrongMic.calls.subscribed).not.toContain(true);
  expect(wrongScreen.calls.subscribed).not.toContain(true);
  expect(wrongScreen.calls.quality).toEqual([]);
  expect(mediaPeerId(child, 'screen_share_audio')).toBeUndefined();
  expect(applyMediaOwners('room', { version: 2, mediaRevision: 17, revision: 2, owners: [{ peerId, identity }] })).toBe(
    true
  );
  lk.service.syncLiveKitParticipants();
  expect(camera.calls.subscribed).toEqual([true, false]);
  expect(mic.calls.subscribed).toEqual([true]);
  expect(peer?.livekitMediaParticipant).toBeNull();
  expect(peer?.livekitParticipant?.identity).toBe(identity);
});

test('revoking native camera permission keeps the microphone subscribed on the same participant', async () => {
  const lk = await loadLiveKitHarness({ autoResolveClient: true });
  const { applyMediaOwners } = await import('../../src/engine/core/media-owners');
  const peerId = 'raw-peer';
  const identity = peerId + '#owner.' + '1'.repeat(32);
  const microphone = fakePublication('microphone');
  const camera = fakePublication('camera');
  const audio = fakePublication('screen-audio');
  const publisher = fakeParticipant(identity, [microphone.publication, camera.publication, audio.publication]);
  lk.syncParticipant(publisher);
  lk.state.serverPeerIds.add(peerId);
  lk.state.serverPeerSyncReady = true;
  expect(
    applyMediaOwners('room', {
      version: 2,
      mediaRevision: 17,
      revision: 1,
      owners: [{ peerId, identity, rawVideo: ['camera'] }]
    })
  ).toBe(true);
  const peer = lk.service.syncLiveKitParticipantById(peerId);
  expect(peer?.livekitParticipant?.identity).toBe(identity);
  expect(peer?.livekitMediaParticipant?.identity).toBe(identity);
  expect(microphone.calls.subscribed).toEqual([true]);
  expect(camera.calls.subscribed).toEqual([true]);
  expect(audio.calls.subscribed).not.toContain(true);

  expect(applyMediaOwners('room', { version: 2, mediaRevision: 17, revision: 2, owners: [{ peerId, identity }] })).toBe(
    true
  );
  lk.service.syncLiveKitParticipants();
  expect(peer?.livekitMediaParticipant).toBeNull();
  expect(camera.calls.subscribed).toEqual([true, false]);
  expect(microphone.calls.subscribed).toEqual([true]);
});

test('remote voices are subscribed while the output is on and unsubscribed while deafened', async () => {
  const lk = await loadLiveKitHarness({ autoResolveClient: true });
  const mic = fakePublication('microphone', { isSubscribed: true, track: liveAudioTrack() });
  const participant = fakeParticipant('peer-a', [mic.publication]);
  lk.state.livekitRoom = { remoteParticipants: new Map([['peer-a', participant]]) };
  lk.syncParticipant(participant);

  lk.service.syncLiveKitVoiceSubscriptions();
  expect(mic.calls.subscribed.at(-1)).toBe(true);
  expect(lk.audio.ensured).toContainEqual({ peerId: 'peer-a' });

  lk.state.outputMuted = true;
  const ensuredBefore = lk.audio.ensured.length;
  lk.service.syncLiveKitVoiceSubscriptions();
  expect(mic.calls.subscribed.at(-1)).toBe(false);
  expect(lk.audio.ensured).toHaveLength(ensuredBefore);
});

test('an unchanged subscription is not requested again', async () => {
  const lk = await loadLiveKitHarness({ autoResolveClient: true });
  const mic = fakePublication('microphone', { isDesired: true, isSubscribed: true });
  const participant = fakeParticipant('peer-a', [mic.publication]);
  lk.state.livekitRoom = { remoteParticipants: new Map([['peer-a', participant]]) };
  lk.syncParticipant(participant);
  lk.service.syncLiveKitVoiceSubscriptions();
  expect(mic.calls.subscribed).toEqual([]);
});

test('a screen nobody here watches is not subscribed', async () => {
  const lk = await loadLiveKitHarness({ autoResolveClient: true });
  const screen = fakePublication('screen-video');
  lk.syncParticipant(fakeParticipant('streamer', [screen.publication]));
  await flushMicrotasks();
  expect(screen.calls.subscribed.filter(Boolean)).toEqual([]);
  expect(screen.calls.quality).toEqual([]);
});

test('a watched screen is subscribed first and then asked for high quality; a preview gets low quality', async () => {
  const lk = await loadLiveKitHarness({ autoResolveClient: true });
  const staged = fakePublication('screen-video');
  lk.state.viewedScreenPeerId = 'streamer';
  lk.syncParticipant(fakeParticipant('streamer', [staged.publication]));
  await flushMicrotasks();
  expect(staged.calls.subscribed).toEqual([true]);
  expect(staged.calls.quality).toEqual([2]);

  const preview = fakePublication('screen-video');
  lk.state.screenSubscribedPeerIds.add('other');
  lk.syncParticipant(fakeParticipant('other', [preview.publication]));
  await flushMicrotasks();
  expect(preview.calls.quality).toEqual([0]);
});

test('a subscribed screen whose track already ended is scheduled for a retry', async () => {
  const lk = await loadLiveKitHarness({ autoResolveClient: true });
  lk.state.viewedScreenPeerId = 'streamer';
  const ended = fakePublication('screen-video', {
    isDesired: true,
    isSubscribed: true,
    track: { mediaStreamTrack: { id: 't', readyState: 'ended' }, mediaStream: { id: 's' } }
  });
  lk.syncParticipant(fakeParticipant('streamer', [ended.publication]));
  await flushMicrotasks();
  // The retry controller coalesces requests by key (screen-subscription-retry.test.ts).
  expect(new Set(lk.retries.scheduled.map((entry) => entry.key))).toEqual(new Set(['screen-video-sid']));
});

// Moved from screen-livekit-resync.test.ts.

test('participant resync preserves screen demand while only screen audio remains published', async () => {
  const lk = await loadLiveKitHarness();
  const existing = { id: 'peer-audio-gap', screen: true, screenAudio: true, voiceIssue: '' };
  lk.state.peers.set(existing.id, existing);
  lk.state.viewedScreenPeerId = existing.id;
  lk.state.screenSubscribedPeerIds.add(existing.id);
  const screenAudio = fakePublication('screen-audio');
  const participant = fakeParticipant(existing.id, [screenAudio.publication], { isScreenShareEnabled: false });

  const synced = lk.syncParticipant(participant);

  expect(synced).toBe(existing);
  expect(existing).toMatchObject({ screen: true, screenAudio: true, livekitParticipant: participant });
  expect(lk.state.viewedScreenPeerId).toBe(existing.id);
  expect(lk.state.screenSubscribedPeerIds.has(existing.id)).toBe(true);
});

test('async quality demand ignores a screen publication replaced under the same SID', async () => {
  const lk = await loadLiveKitHarness();
  const stale = fakePublication('screen-video');
  const participant = fakeParticipant('peer-republished', [stale.publication]);
  lk.state.viewedScreenPeerId = participant.identity;

  const peer = lk.syncParticipant(participant);
  expect(lk.livekitClientResolvers).toHaveLength(1);

  const replacement = {
    ...stale.publication,
    setVideoQuality() {
      throw new Error('replacement quality is handled by its own demand sync');
    }
  };
  participant.trackPublications.set(stale.publication.trackSid, replacement);
  lk.livekitClientResolvers.shift()?.();
  await flushMicrotasks();

  expect(peer?.livekitParticipant).toBe(participant);
  expect(stale.calls.quality).toEqual([]);
});

test('late screen subscription cannot override authoritative screen stop', async () => {
  const lk = await loadLiveKitHarness();
  const existing = {
    id: 'peer-late-screen',
    screen: false,
    screenAudio: false,
    screenAuthoritative: false,
    screenStream: null,
    voiceIssue: ''
  };
  lk.state.peers.set(existing.id, existing);
  lk.state.viewedScreenPeerId = existing.id;
  const screen = fakePublication('screen-video', {
    isDesired: true,
    isSubscribed: true,
    track: {
      mediaStream: { id: 'late-screen-stream' },
      mediaStreamTrack: { id: 'late-screen-track', readyState: 'live' }
    }
  });

  const synced = lk.syncParticipant(fakeParticipant(existing.id, [screen.publication]));

  expect(synced).toBe(existing);
  expect(lk.screenAttachments).toEqual([]);
  expect(lk.detachedScreens).toEqual([existing.id]);
  expect(screen.calls.subscribed.at(-1)).toBe(false);
  expect(existing).toMatchObject({ screen: false, screenAudio: false, screenStream: null });
});

test('a token request that races the realtime join is retried while the join is still current', async () => {
  vi.useFakeTimers();
  let attempts = 0;
  let current = true;
  const lk = await loadLiveKitHarness({
    autoResolveClient: true,
    requestToken: async () => {
      attempts += 1;
      if (attempts < 3) throw lk.refusal('not in room', 'not_in_room');
      // Stop right after the credentials arrive, before any LiveKit connection.
      current = false;
      return { token: 't', url: 'wss://lk' };
    }
  });
  const connecting = lk.service.connectLiveKitRoom('Анна', () => current);
  await vi.advanceTimersByTimeAsync(500);
  await vi.advanceTimersByTimeAsync(1_000);
  await expect(connecting).resolves.toBe(false);
  expect(attempts).toBe(3);
  vi.useRealTimers();
});

test('a token request is not retried once the join was abandoned, nor for other errors', async () => {
  vi.useFakeTimers();
  let attempts = 0;
  const lk = await loadLiveKitHarness({
    autoResolveClient: true,
    requestToken: async () => {
      attempts += 1;
      throw lk.refusal('not in room', 'not_in_room');
    }
  });
  const abandoned = lk.service.connectLiveKitRoom('Анна', () => false);
  const assertion = expect(abandoned).rejects.toThrow('not in room');
  await vi.advanceTimersByTimeAsync(500);
  await assertion;
  expect(attempts).toBe(1);

  const other = await loadLiveKitHarness({
    requestToken: async () => {
      throw new Error('room full');
    }
  });
  await expect(other.service.connectLiveKitRoom('Анна', () => true)).rejects.toThrow('room full');
  vi.useRealTimers();
});

test('a call without a microphone still connects, to listen, and publishes nothing', async () => {
  const lk = await loadLiveKitHarness({ autoResolveClient: true });
  lk.state.localStream = null;

  await expect(lk.service.connectLiveKitRoom('Анна', () => true)).resolves.toBe(true);
  const room = defined(lk.rooms.at(-1), 'LiveKit room');
  expect(room.disconnected).toBe(false);
  expect(room.published).toEqual([]);
});

test('the others are heard before this client finishes publishing its own microphone', async () => {
  const mic = fakePublication('microphone', { track: liveAudioTrack() });
  const participant = fakeParticipant('peer-a', [mic.publication]);
  let finishPublishing = () => {};
  const lk = await loadLiveKitHarness({
    autoResolveClient: true,
    requestToken: async () => ({ token: 't', url: 'wss://lk' }),
    onConnect: (room) => {
      room.remoteParticipants.set('peer-a', participant);
      room.publishGate = new Promise<void>((resolve) => (finishPublishing = resolve));
    }
  });
  const track = { kind: 'audio', stop() {} };
  lk.state.localStream = { getAudioTracks: () => [track], getTracks: () => [track] };

  const joining = lk.service.connectLiveKitRoom('Анна');
  await vi.waitFor(() => expect(mic.calls.subscribed.at(-1)).toBe(true));
  expect(defined(lk.rooms[0], 'room').published).toEqual([]);

  finishPublishing();
  await expect(joining).resolves.toBe(true);
  expect(defined(lk.rooms[0], 'room').published).toHaveLength(1);
});
