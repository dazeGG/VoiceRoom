/// <reference lib="dom" />
// @ts-check

const http = require('node:http');
const { readFile } = require('node:fs/promises');
const { dirname, join } = require('node:path');
const { chromium } = require('playwright');

/** @typedef {import('@voiceroom/shared/contracts/admission').NativeVoiceMediaSource} MediaSource */
/** @typedef {import('livekit-client').RemoteTrackPublication} RemoteTrackPublication */
/** @typedef {Window & typeof globalThis & {
 *   LivekitClient?: Pick<typeof import('livekit-client'), 'Room' | 'RoomEvent' | 'Track'>,
 *   mixedMediaFixture?: {
 *     room: import('livekit-client').Room,
 *     decoded: Map<string, string>,
 *     taps: Map<string, AnalyserNode>
 *   }
 * }} FixtureWindow */
/** @typedef {{
 *   publish(...sources: MediaSource[]): Promise<void>,
 *   seen(id: string, source: 'camera' | 'screen_share'): Promise<boolean>,
 *   heard(id: string, source: 'microphone' | 'screen_share_audio'): Promise<boolean>
 * }} MixedPeer */

/**
 * @param {import('node:test').TestContext} t
 * @returns {Promise<(grant: { url: string, token: string }) => Promise<MixedPeer>>}
 */
async function mixedBrowsers(t) {
  const script = await readFile(join(dirname(require.resolve('livekit-client')), 'livekit-client.umd.js'));
  const server = http.createServer((req, res) => {
    if (req.url === '/sdk') res.writeHead(200, { 'content-type': 'application/javascript' }).end(script);
    else res.end('<!doctype html><body><script src="/sdk"></script>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => {
    server.close();
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a loopback TCP listener');
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
  t.after(() => browser.close());
  return async (grant) => {
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1:' + address.port);
    await page.evaluate(
      async ({ url, token }) => {
        /** @type {FixtureWindow} */
        const fixture = window;
        const sdk = fixture.LivekitClient;
        if (!sdk) throw new Error('Missing LiveKit browser SDK');
        const { Room, RoomEvent, Track } = sdk;
        const room = new Room();
        /** @type {Map<string, string>} */
        const decoded = new Map();
        const audio = new AudioContext();
        /** @type {Map<string, AnalyserNode>} */
        const taps = new Map();
        await audio.resume();
        fixture.mixedMediaFixture = { room, decoded, taps };
        /** @param {RemoteTrackPublication} pub */
        const subscribe = (pub) => pub.setSubscribed(true);
        room.on(RoomEvent.TrackPublished, subscribe);
        room.on(RoomEvent.TrackSubscribed, (track, pub, remote) => {
          const element = track.attach();
          element.muted = true;
          document.body.append(element);
          const key = remote.identity + ':' + pub.source;
          if (element instanceof HTMLVideoElement)
            element.requestVideoFrameCallback(() => decoded.set(key, pub.trackSid));
          else if (track.kind === Track.Kind.Audio) {
            const analyser = audio.createAnalyser();
            analyser.fftSize = 4096;
            analyser.smoothingTimeConstant = 0;
            audio.createMediaStreamSource(new MediaStream([track.mediaStreamTrack])).connect(analyser);
            taps.set(key, analyser);
          }
          void element.play();
        });
        await room.connect(url, token, { autoSubscribe: false });
        for (const participant of room.remoteParticipants.values())
          for (const pub of participant.trackPublications.values()) subscribe(pub);
      },
      { url: grant.url, token: grant.token }
    );
    return {
      async publish(...sources) {
        await page.evaluate(async (sources) => {
          /** @type {FixtureWindow} */
          const fixture = window;
          const sdk = fixture.LivekitClient;
          const room = fixture.mixedMediaFixture?.room;
          if (!sdk || !room) throw new Error('Missing mixed-media browser fixture');
          const participant = room.localParticipant;
          const { Source } = sdk.Track;
          for (const source of sources) {
            if (source !== 'screen_share_audio') {
              const canvas = document.createElement('canvas');
              canvas.width = 640;
              canvas.height = 360;
              const ctx = canvas.getContext('2d');
              const [video] = canvas.captureStream(10).getVideoTracks();
              if (!ctx || !video) throw new Error('Synthetic camera or screen could not be created');
              let frame = 0;
              setInterval(() => {
                ctx.fillStyle = frame++ % 2 ? '#307d41' : '#d07143';
                ctx.fillRect(0, 0, canvas.width, canvas.height);
              }, 100);
              await participant.publishTrack(video, {
                source: source === 'camera' ? Source.Camera : Source.ScreenShare,
                simulcast: true
              });
              continue;
            }
            const audio = new AudioContext(),
              oscillator = audio.createOscillator(),
              sink = audio.createMediaStreamDestination();
            oscillator.frequency.value = 620;
            oscillator.connect(sink);
            oscillator.start();
            await audio.resume();
            const [track] = sink.stream.getAudioTracks();
            if (!track) throw new Error('Synthetic screen audio could not be created');
            await participant.publishTrack(track, { source: Source.ScreenShareAudio });
          }
        }, sources);
      },
      seen: (id, source) =>
        page.evaluate(
          ({ id, source }) => {
            /** @type {FixtureWindow} */
            const fixture = window;
            return fixture.mixedMediaFixture?.decoded.has(id + ':' + source) ?? false;
          },
          { id, source }
        ),
      heard: (id, source) =>
        page.evaluate(
          ({ id, source }) => {
            /** @type {FixtureWindow} */
            const fixture = window;
            const analyser = fixture.mixedMediaFixture?.taps.get(id + ':' + source);
            if (!analyser) return false;
            const expected = source === 'microphone' ? 400 : 620;
            const bins = new Float32Array(analyser.frequencyBinCount);
            analyser.getFloatFrequencyData(bins);
            let total = 0;
            let matching = 0;
            for (const [index, value] of bins.entries()) {
              const power = 10 ** (value / 10);
              total += power;
              if (Math.abs((index * analyser.context.sampleRate) / analyser.fftSize - expected) < 40) matching += power;
            }
            return total > 1e-8 && matching / total > 0.5;
          },
          { id, source }
        )
    };
  };
}
module.exports = { mixedBrowsers };
