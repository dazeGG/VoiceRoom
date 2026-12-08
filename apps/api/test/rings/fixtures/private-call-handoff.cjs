const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const tls = require('node:tls');
const { createRequire } = require('node:module');
const { spawn, execFileSync } = require('node:child_process');
const { tmpdir } = require('node:os');
const { cp, mkdir, mkdtemp, writeFile, readFile, rm } = require('node:fs/promises');
const { build } = require('esbuild');
const { chromium } = require('playwright');
const { Value } = require('typebox/value');
const { Type } = require('typebox');
const root = path.resolve(__dirname, '../../../../..');
const base = '14deecf76744507c55c85de3d75206643bbfd85f';
/** @typedef {{callId:string;peer:string;url:string;token:string;initiator:boolean}} BrowserInput */
/** @typedef {{code():string[]|null;sid:string;roster(peer:string):void;tone(hz:number):Promise<void>;decoded(peer:string,hz:number):boolean;info():unknown}} BrowserFixture */
/** @typedef {{nodeFixture:BrowserFixture;Driver:{connect(input:BrowserInput):Promise<void>};LivekitClient:typeof import('livekit-client')}} FixtureWindow */
/** @typedef {import('@voiceroom/shared/contracts/rings').PrivateCallBootstrap} Bootstrap */
/** @typedef {{peer:string;state:string|null}} NativePeer */
/** @typedef {{peers:Array<{identity:string;tracks:Array<{sid:string;source:string}>}>}} OwnerSnapshot */
/** @typedef {{kind:'private-peer';payload:NativePeer} | {kind:'owner-media';payload:OwnerSnapshot} | {kind:'ignored'}} NativeEvent */
/** @typedef {{start():Promise<void>;stop():Promise<boolean>;request(kind:string,payload?:object):Promise<unknown>;on(event:'event',listener:(frame:NativeEvent)=>void):void;off(event:'event',listener:(frame:NativeEvent)=>void):void}} FixtureSession */
/** @typedef {new (helper:string, options:{privateV1:true;privateOrigins:string[];spawnChild(exe:string,args:string[],options:import('node:child_process').SpawnOptions):import('node:child_process').ChildProcess})=>FixtureSession} FixtureSessionConstructor */
/** @typedef {{snapshot():Promise<NativePeer>;publish(state:string):Promise<void>;install(key:{state:string;index:number;key:Uint8Array}):Promise<void>;close():Promise<void>;onPeer(listener:(peer:NativePeer)=>void):()=>void}} AgreementPort */
/** @typedef {(options:{role:'initiator'|'responder';callId:string;peer:string;current:()=>boolean;onSecured:(code:string[])=>void;onFailure:(reason:string)=>void;port:AgreementPort})=>{stop():Promise<void>}} AgreementFactory */
const PeerState = Type.Object({ peer: Type.String(), state: Type.Union([Type.String(), Type.Null()]) });
const BuilderFiles = Type.Object({ files: Type.Array(Type.String()) });

/** @param {import('node:test').TestContext} t */
async function browsers(t) {
  const dist = path.dirname(require.resolve('livekit-client'));
  const scripts = new Map([
    ['/sdk', await readFile(path.join(dist, 'livekit-client.umd.js'))],
    ['/worker.js', await readFile(path.join(dist, 'livekit-client.e2ee.worker.js'))]
  ]);
  for (const old of [true, false]) {
    const out = await build({
      stdin: {
        resolveDir: root,
        sourcefile: 'fixture-browser.ts',
        contents: `
        import * as production from './packages/call/src/engine/e2ee/call-room-e2ee.ts';
        import {state} from './core/room-runtime.store';
        window.productionCall={...production,state};
        export const connect=${require('./private-call-browser.cjs').connect.toString()};`
      },
      bundle: true,
      format: 'iife',
      globalName: 'Driver',
      write: false,
      logLevel: 'silent',
      plugins: [
        {
          name: 'injected-browser-adapters',
          setup(builder) {
            builder.onResolve({ filter: /core\/room-runtime\.store$/ }, () => ({
              path: 'state',
              namespace: 'fixture'
            }));
            builder.onResolve({ filter: /media\/livekit-runtime$/ }, () => ({ path: 'sdk', namespace: 'fixture' }));
            builder.onResolve({ filter: /^\.\.\/diagnostics$/ }, () => ({ path: 'logger', namespace: 'fixture' }));
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
              contents:
                path === 'state'
                  ? 'export const state={callId:undefined,callE2eeInitiator:false,callE2ee:null,serverPeerIds:new Set()}'
                  : path === 'sdk'
                    ? 'export const loadLiveKitClient=async()=>({...window.LivekitClient,createE2eeWorker:()=>new Worker("/worker.js")});'
                    : 'export const createLogger=()=>({warn(){}});export const errorContext=()=>({});'
            }));
            if (old)
              builder.onLoad({ filter: /[\\/]e2ee[\\/](?:call-room-e2ee|key-agreement)\.ts$/ }, ({ path: file }) => ({
                contents: execFileSync(
                  'git',
                  ['show', base + ':' + path.relative(root, file).split(path.sep).join('/')],
                  { cwd: root, encoding: 'utf8' }
                ),
                loader: 'ts',
                resolveDir: path.dirname(file)
              }));
          }
        }
      ]
    });
    scripts.set(old ? '/old' : '/current', out.outputFiles[0].contents);
  }
  const server = http.createServer((req, res) => {
    const asset = scripts.get(req.url);
    if (asset) {
      res.setHeader('content-type', 'application/javascript');
      res.end(Buffer.from(asset));
    } else
      res.end(
        '<!doctype html><body><script src="/sdk"></script><script src="' +
          (req.url === '/legacy' ? '/old' : '/current') +
          '"></script>'
      );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const browser = await chromium.launch({
    args: ['--allow-loopback-in-peer-connection', '--mute-audio', '--autoplay-policy=no-user-gesture-required']
  });
  t.after(() => browser.close());
  /** @param {BrowserInput} input @param {boolean} old */
  const connect = async (input, old) => {
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1:' + server.address().port + (old ? '/legacy' : '/browser'));
    await page.evaluate(
      (input) => /** @type {FixtureWindow} */ (/** @type {unknown} */ (globalThis)).Driver.connect(input),
      input
    );
    return {
      info: () =>
        page.evaluate(() => /** @type {FixtureWindow} */ (/** @type {unknown} */ (globalThis)).nodeFixture.info()),
      code: () =>
        page.evaluate(() => /** @type {FixtureWindow} */ (/** @type {unknown} */ (globalThis)).nodeFixture.code()),
      sid: () =>
        page.evaluate(() => /** @type {FixtureWindow} */ (/** @type {unknown} */ (globalThis)).nodeFixture.sid),
      roster: (/** @type {string} */ peer) =>
        page.evaluate(
          (peer) => /** @type {FixtureWindow} */ (/** @type {unknown} */ (globalThis)).nodeFixture.roster(peer),
          peer
        ),
      tone: (/** @type {number} */ hz) =>
        page.evaluate(
          (hz) => /** @type {FixtureWindow} */ (/** @type {unknown} */ (globalThis)).nodeFixture.tone(hz),
          hz
        ),
      decoded: (/** @type {string} */ peer, /** @type {number} */ hz) =>
        page.evaluate(
          ({ peer, hz }) =>
            /** @type {FixtureWindow} */ (/** @type {unknown} */ (globalThis)).nodeFixture.decoded(peer, hz),
          { peer, hz }
        )
    };
  };
  connect.media = async (/** @type {{url:string;token:string}} */ { url, token }) => {
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1:' + server.address().port + '/browser');
    await page.evaluate(
      async ({ url, token }) => {
        const room = new /** @type {FixtureWindow} */ (/** @type {unknown} */ (globalThis)).LivekitClient.Room();
        await room.connect(url, token, { autoSubscribe: false });
      },
      { url, token }
    );
    return () => page.close();
  };
  return connect;
}
/** @param {import('node:test').TestContext} t @param {string} desktop @param {Bootstrap} input @param {'initiator'|'responder'} role */
async function native(t, desktop, input, role = 'initiator') {
  const runtime = /** @type {unknown} */ (require(path.join(desktop, 'electron/native/voice')));
  assert.ok(
    runtime && typeof runtime === 'object' && 'VoiceSession' in runtime && typeof runtime.VoiceSession === 'function'
  );
  const VoiceSession = /** @type {FixtureSessionConstructor} */ (runtime.VoiceSession);
  const helper =
    process.env.VR_VOICE_TEST_PRIVATE_HELPER ||
    path.join(desktop, 'native/voice/target/x86_64-pc-windows-msvc/release/voiceroom-voice.exe');
  const dir = await mkdtemp(path.join(tmpdir(), 'vr-private-api-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const endpoint = 'test-input:tone';
  const inputs = path.join(dir, 'inputs.json'),
    outputs = path.join(dir, 'outputs.json');
  await writeFile(inputs, JSON.stringify([{ id: endpoint, name: 'tone', isDefault: true }]));
  await writeFile(outputs, JSON.stringify([{ id: 'test-output:private', name: 'output', isDefault: true }]));
  let blocks = 0;
  /** @type {OwnerSnapshot|undefined} */
  let media;
  const session = new VoiceSession(helper, {
    privateV1: true,
    privateOrigins: [new URL(input.url).origin],
    spawnChild(exe, args, opts) {
      const child = spawn(exe, args, {
        ...opts,
        env: {
          ...process.env,
          TOKIO_WORKER_THREADS: '2',
          VR_VOICE_TEST_ENDPOINTS: outputs,
          VR_VOICE_TEST_INPUTS: inputs,
          VR_VOICE_TEST_VIRTUAL_OUTPUTS: '1'
        },
        stdio: ['pipe', 'pipe', 'pipe']
      });
      require('node:readline')
        .createInterface({ input: child.stderr })
        .on('line', (line) => {
          const match = /^voice-test source \d+ \d+ (\d+)$/.exec(line);
          if (match && Number(match[1]) > 200) blocks++;
        });
      return child;
    }
  });
  session.on('event', (frame) => {
    if (frame.kind === 'owner-media') media = frame.payload;
  });
  t.after(() => session.stop());
  await session.start();
  await session.request('private-join', {
    callId: input.callId,
    peer: input.peer,
    localPeer: input.identity,
    generation: input.generation,
    room: input.room,
    url: input.url,
    token: input.token,
    muted: true,
    tracks: []
  });
  await assert.rejects(session.request('owner-arm'), { code: 'private-agreement' });
  const src = await build({
    entryPoints: [path.join(root, 'packages/call/src/engine/e2ee/native-call-agreement.ts')],
    platform: 'node',
    bundle: true,
    format: 'esm',
    write: false
  });
  const bundled = /** @type {unknown} */ (
    await import('data:text/javascript;base64,' + Buffer.from(src.outputFiles[0].contents).toString('base64'))
  );
  assert.ok(
    bundled &&
      typeof bundled === 'object' &&
      'startNativeCallAgreement' in bundled &&
      typeof bundled.startNativeCallAgreement === 'function'
  );
  const startNativeCallAgreement = /** @type {AgreementFactory} */ (bundled.startNativeCallAgreement);
  /** @type {string[]|undefined} */
  let code;
  /** @type {string|undefined} */
  let failure;
  const agreement = startNativeCallAgreement({
    role,
    callId: input.callId,
    peer: input.peer,
    current: () => true,
    onSecured: (c) => (code = c),
    onFailure: (f) => (failure = f),
    port: {
      async snapshot() {
        const state = await session.request('private-snapshot');
        assert.ok(Value.Check(PeerState, state));
        return state;
      },
      async publish(state) {
        await session.request('private-attribute', { state });
      },
      async install(key) {
        await session.request('private-key', key);
      },
      async close() {
        await session.stop();
      },
      onPeer(fn) {
        const notify = (/** @type {NativeEvent} */ frame) => {
          if (frame.kind === 'private-peer') fn(frame.payload);
        };
        session.on('event', notify);
        return () => session.off('event', notify);
      }
    }
  });
  return {
    code() {
      assert.equal(failure, undefined);
      return code;
    },
    async tone() {
      await session.request('owner-arm');
      await session.request('update', { tracks: [], muted: false });
      await session.request('owner-mic', { enabled: true, inputDevice: endpoint });
    },
    remoteTrack: () =>
      media?.peers.find((p) => p.identity === input.peer)?.tracks.find((v) => v.source === 'microphone')?.sid,
    listen: (/** @type {string | undefined} */ sid) => {
      assert.ok(sid);
      return session.request('update', { tracks: [sid], muted: false });
    },
    blocks: () => blocks,
    close: () => agreement.stop()
  };
}
/**
 * Runs the two real Desktop media controllers against the same API/SFU already
 * owned by the lifecycle test. TLS is pinned to the disposable fixture cert.
 * The native parents keep their loopback WS endpoint; the packaged media
 * children exercise the production WSS checks through the transparent tunnel.
 * @param {import('node:test').TestContext} t
 * @param {string} desktop
 * @param {{socketPath:string, sfuOrigin:string, apiKey:string, apiSecret:string, owners:Array<{cookie:string,seatToken:string,grant:import('@voiceroom/shared/contracts/rings').PrivateCallBootstrap}>}} options
 */
async function admittedElectron(t, desktop, { socketPath, sfuOrigin, apiKey, apiSecret, owners }) {
  const loadDesktop = createRequire(path.join(desktop, 'package.json'));
  const fixtureDir = path.join(desktop, 'test/fixtures');
  const temp = await mkdtemp(path.join(tmpdir(), 'vr-private-admitted-'));
  /** @type {Array<()=>void|Promise<void>>} */
  const disposers = [];
  t.after(async () => {
    try {
      for (const dispose of disposers.reverse()) await dispose();
    } finally {
      await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
  const tlsOptions = {
    key: await readFile(path.join(fixtureDir, 'native-voice-tls-loopback-key.pem')),
    cert: await readFile(path.join(fixtureDir, 'native-voice-tls-loopback-cert.pem'))
  };
  /** @type {Set<import('node:net').Socket>} */
  const ports = new Set();
  const first = owners[0];
  assert.ok(first);
  const rawGate = new URL(first.grant.url);
  assert.equal(rawGate.hostname, '127.0.0.1');
  /** @param {import('node:net').Socket} socket */
  function remember(socket) {
    ports.add(socket);
    socket.once('close', () => ports.delete(socket));
  }
  const rtc = tls.createServer(tlsOptions, (downstream) => {
    const upstream = net.connect(Number(rawGate.port), '127.0.0.1');
    for (const [live, other] of [
      [downstream, upstream],
      [upstream, downstream]
    ]) {
      remember(live);
      live.on('error', () => other.destroy());
      live.on('close', () => other.destroy());
      live.pipe(other);
    }
  });
  /**
   * @param {import('node:net').Server} server
   * @returns {Promise<number>}
   */
  function listen(server) {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (address && typeof address === 'object') resolve(address.port);
        else reject(Error('Missing local server port'));
      });
    });
  }
  const rtcPort = await listen(rtc);
  disposers.push(() => {
    for (const socket of ports) socket.destroy();
    rtc.close();
  });
  const rtcOrigin = 'wss://127.0.0.1:' + rtcPort;
  const nativeEndpoint = '/api/call-rings/' + first.grant.callId + '/native-voice';
  const mediaEndpoint = nativeEndpoint + '/media';
  /** @param {string} url */
  const secureAdmission = (url) => {
    const issued = new URL(url);
    assert.equal(issued.origin, rawGate.origin);
    return rtcOrigin + issued.pathname + issued.search;
  };
  const app = https.createServer(tlsOptions, (request, response) => {
    if (request.method === 'GET' && request.url === '/fixture') {
      response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Call fixture</title>');
      return;
    }
    if (
      request.method !== 'POST' ||
      ![
        nativeEndpoint + '/activate',
        mediaEndpoint,
        ...['activate', 'renew', 'retire', 'mapping'].map((suffix) => mediaEndpoint + '/' + suffix)
      ].includes(request.url ?? '')
    ) {
      response.writeHead(404).end();
      return;
    }
    const upstream = http.request(
      {
        socketPath,
        path: request.url,
        method: 'POST',
        headers: request.headers
      },
      (result) => {
        let raw = '';
        result.on('data', (/** @type {Buffer} */ chunk) => {
          raw += chunk.toString();
        });
        result.on('end', () => {
          try {
            const value = /** @type {unknown} */ (JSON.parse(raw));
            if (result.statusCode === 200 && request.url === mediaEndpoint) {
              assert.ok(value && typeof value === 'object' && 'url' in value && typeof value.url === 'string');
              value.url = secureAdmission(value.url);
            }
            response
              .writeHead(result.statusCode ?? 502, { 'content-type': 'application/json' })
              .end(JSON.stringify(value));
          } catch {
            response.writeHead(502).end();
          }
        });
      }
    );
    upstream.on('error', () => response.writeHead(502).end());
    request.pipe(upstream);
  });
  app.on('connection', remember);
  const appPort = await listen(app);
  disposers.push(() => {
    for (const socket of ports) socket.destroy();
    app.close();
  });

  let archive = process.env.VR_PRIVATE_TEST_ASAR;
  if (!archive) {
    const runtime = path.join(temp, 'runtime');
    const config = /** @type {unknown} */ (loadDesktop('./electron-builder.config'));
    assert.ok(Value.Check(BuilderFiles, config));
    for (const file of config.files) {
      if (!/^electron\/(?:native|ui\/(?:private-media|kit))\/[^*]+$/.test(file)) continue;
      const target = path.join(runtime, file);
      await mkdir(path.dirname(target), { recursive: true });
      await cp(path.join(desktop, file), target);
    }
    archive = path.join(temp, 'app.asar');
    const assembler = /** @type {unknown} */ (loadDesktop('@electron/asar'));
    assert.ok(
      assembler &&
        typeof assembler === 'object' &&
        'createPackage' in assembler &&
        typeof assembler.createPackage === 'function'
    );
    const createPackage = /** @type {(source:string,destination:string)=>Promise<void>} */ (assembler.createPackage);
    await createPackage(runtime, archive);
  }
  const input = path.join(temp, 'input.json'),
    output = path.join(temp, 'output.json');
  await writeFile(input, JSON.stringify([{ id: 'test-input:tone', name: 'Synthetic tone', isDefault: true }]));
  await writeFile(output, JSON.stringify([{ id: 'test-output:private', name: 'Synthetic output', isDefault: true }]));
  const { SystemRoot, WINDIR, Path, TEMP, TMP, LOCALAPPDATA, APPDATA, USERPROFILE, ComSpec } = process.env;
  const env = {
    SystemRoot,
    WINDIR,
    Path,
    TEMP,
    TMP,
    LOCALAPPDATA,
    APPDATA,
    USERPROFILE,
    ComSpec,
    VR_PRIVATE_TEST_ASAR: archive,
    VR_VOICE_TEST_WEB: root,
    VR_PRIVATE_ADMITTED_FIXTURE: JSON.stringify({
      origin: 'https://127.0.0.1:' + appPort,
      rtcOrigin,
      sfuOrigin,
      apiKey,
      apiSecret,
      owners,
      input,
      output,
      helper: process.env.VR_VOICE_TEST_PRIVATE_HELPER
    })
  };
  const launcher = /** @type {unknown} */ (loadDesktop('electron'));
  assert.ok(typeof launcher === 'string');
  const child = spawn(
    launcher,
    [
      '--allow-loopback-in-peer-connection',
      '--mute-audio',
      '--user-data-dir=' + path.join(temp, 'profile'),
      path.join(fixtureDir, 'private-media-host-electron.cjs')
    ],
    { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
  );
  /** @type {Promise<number|null>} */
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (/** @type {number|null} */ code) => resolve(code));
  });
  disposers.push(async () => {
    child.kill();
    await exited.catch(() => {});
  });
  let log = '';
  child.stdout.on('data', (/** @type {Buffer} */ bytes) => {
    log += bytes.toString();
  });
  child.stderr.on('data', (/** @type {Buffer} */ bytes) => {
    log += bytes.toString();
  });
  const code = await exited;
  for (const owner of owners)
    log = log.replaceAll(owner.cookie, '[redacted]').replaceAll(owner.grant.token, '[redacted]');
  assert.equal(code, 0, log.replaceAll(/vr_gate_credential=[^\s&"']+/g, 'vr_gate_credential=[redacted]'));
  assert.match(log, /Authenticated mixed call decoded camera pixels and both native microphones/);
  for (const line of log.split(/\r?\n/).filter((entry) => entry.startsWith('Packaged closure order')))
    t.diagnostic(line);
}
module.exports = { admittedElectron, browsers, native };
