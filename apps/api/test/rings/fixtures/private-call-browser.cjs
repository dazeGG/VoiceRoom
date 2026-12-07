/// <reference lib="dom" />

/** @typedef {{ callId: string; peer: string; token: string; url: string; initiator: boolean }} ConnectInput */
/** @typedef {import('livekit-client').Room} Room */
/** @typedef {import('livekit-client').RemoteTrackPublication} RemoteTrackPublication */
/** @typedef {{
 *   options: NonNullable<import('livekit-client').RoomOptions['encryption']>,
 *   bind(room: Room): void
 * }} RoomEncryption */
/** @typedef {{
 *   callId: string | undefined,
 *   callE2eeInitiator: boolean,
 *   callE2ee: { phase: 'agreeing' | 'secured' | 'failed'; code: string[] | null } | null,
 *   serverPeerIds: Set<string>
 * }} CallState */
/** @typedef {{
 *   createCallRoomEncryption(): Promise<RoomEncryption>,
 *   startCallRoomE2ee(room: Room, current: () => boolean, onPeerRed: (peerRed: boolean) => void): Promise<void>,
 *   isCallPublicationAllowed(publication: RemoteTrackPublication): boolean,
 *   state: CallState
 * }} ProductionCall */
/** @typedef {Pick<typeof import('livekit-client'), 'Room' | 'Track' | 'RoomEvent'>} LiveKitBundle */

// The fixture supplies inputs at the browser adapter boundary: the signed token,
// the API-seated peer IDs and an oscillator instead of a physical microphone.
/** @param {ConnectInput} input */
async function connect({ callId, peer, token, url, initiator }) {
  // These globals are installed by the fixture's separately bundled production adapter and SDK.
  // Keep the validators inside connect so they travel with its serialized body.
  /** @param {unknown} value @returns {value is ProductionCall} */
  function isProductionCall(value) {
    return (
      typeof value === 'object' &&
      value !== null &&
      'createCallRoomEncryption' in value &&
      typeof value.createCallRoomEncryption === 'function' &&
      'startCallRoomE2ee' in value &&
      typeof value.startCallRoomE2ee === 'function' &&
      'isCallPublicationAllowed' in value &&
      typeof value.isCallPublicationAllowed === 'function' &&
      'state' in value &&
      typeof value.state === 'object' &&
      value.state !== null &&
      'callId' in value.state &&
      'callE2eeInitiator' in value.state &&
      typeof value.state.callE2eeInitiator === 'boolean' &&
      'callE2ee' in value.state &&
      'serverPeerIds' in value.state &&
      value.state.serverPeerIds instanceof Set
    );
  }

  /** @param {unknown} value @returns {value is LiveKitBundle} */
  function isLiveKitBundle(value) {
    return (
      typeof value === 'object' &&
      value !== null &&
      'Room' in value &&
      typeof value.Room === 'function' &&
      'Track' in value &&
      typeof value.Track === 'function' &&
      'Source' in value.Track &&
      typeof value.Track.Source === 'object' &&
      value.Track.Source !== null &&
      'Microphone' in value.Track.Source &&
      value.Track.Source.Microphone === 'microphone' &&
      'RoomEvent' in value &&
      typeof value.RoomEvent === 'object' &&
      value.RoomEvent !== null &&
      'TrackPublished' in value.RoomEvent &&
      value.RoomEvent.TrackPublished === 'trackPublished' &&
      'TrackSubscribed' in value.RoomEvent &&
      value.RoomEvent.TrackSubscribed === 'trackSubscribed'
    );
  }

  const production = 'productionCall' in window ? window.productionCall : undefined;
  const sdk = 'LivekitClient' in window ? window.LivekitClient : undefined;
  if (!isProductionCall(production) || !isLiveKitBundle(sdk)) throw Error('Missing private call browser fixture');
  const { createCallRoomEncryption, startCallRoomE2ee, isCallPublicationAllowed, state } = production;
  state.callId = callId;
  state.callE2eeInitiator = initiator;
  state.serverPeerIds = new Set([peer]);
  const encryption = await createCallRoomEncryption();
  const room = new sdk.Room({ encryption: encryption.options });
  encryption.bind(room);
  const audio = new AudioContext();
  /** @type {Map<string, { analyser: AnalyserNode; source: MediaStreamAudioSourceNode; sid: string }>} */
  const tracks = new Map();
  await audio.resume();
  function subscribe() {
    for (const remote of room.remoteParticipants.values())
      for (const pub of remote.trackPublications.values())
        pub.setSubscribed(
          state.serverPeerIds.has(remote.identity) &&
            pub.source === sdk.Track.Source.Microphone &&
            isCallPublicationAllowed(pub)
        );
  }
  room.on(sdk.RoomEvent.TrackPublished, subscribe);
  room.on(sdk.RoomEvent.TrackSubscribed, (track, pub, remote) => {
    const element = track.attach();
    element.muted = true;
    document.body.append(element);
    void element.play();
    const source = audio.createMediaStreamSource(new MediaStream([track.mediaStreamTrack]));
    const analyser = audio.createAnalyser();
    analyser.fftSize = 4096;
    analyser.smoothingTimeConstant = 0;
    source.connect(analyser);
    tracks.set(remote.identity, { analyser, source, sid: pub.trackSid });
  });
  await room.setE2EEEnabled(true);
  await room.connect(url, token, { autoSubscribe: false });
  await startCallRoomE2ee(room, () => true, subscribe);
  const nodeFixture = {
    sid: room.localParticipant.sid,
    /** @param {string} peerId */
    roster(peerId) {
      state.serverPeerIds = new Set([peerId]);
      subscribe();
    },
    info: () => ({
      audio: audio.state,
      tracks: [...tracks.keys()],
      secured: state.callE2ee?.phase,
      remotes: [...room.remoteParticipants].map(([id, p]) => [
        id,
        [...p.trackPublications.values()].map((v) => ({ sub: v.isSubscribed, encrypted: v.isEncrypted }))
      ])
    }),
    code: () => (state.callE2ee?.phase === 'secured' ? state.callE2ee.code : null),
    /** @param {number} hz */
    async tone(hz) {
      const oscillator = audio.createOscillator(),
        gain = audio.createGain(),
        sink = audio.createMediaStreamDestination();
      oscillator.frequency.value = hz;
      gain.gain.value = 0.1;
      oscillator.connect(gain);
      gain.connect(sink);
      oscillator.start();
      const [track] = sink.stream.getAudioTracks();
      if (!track) throw Error('Missing oscillator audio track');
      await room.localParticipant.publishTrack(track, {
        source: sdk.Track.Source.Microphone,
        red: false
      });
    },
    /** @param {string} peerId @param {number} hz */
    decoded(peerId, hz) {
      const data = tracks.get(peerId);
      if (!data) return false;
      const bins = new Float32Array(data.analyser.frequencyBinCount);
      data.analyser.getFloatFrequencyData(bins);
      let total = 0,
        tone = 0;
      for (let i = 1; i < bins.length; i++) {
        const power = 10 ** ((bins[i] ?? -Infinity) / 10);
        total += power;
        if (Math.abs((i * audio.sampleRate) / 4096 - hz) < 50) tone += power;
      }
      return total > 1e-10 && tone / total > 0.6;
    }
  };
  Object.assign(window, { nodeFixture });
}

module.exports = { connect };
