import { onTestFinished, test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createServer as createHttpServer, get, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync, gzipSync } from 'node:zlib';
import { JSDOM } from 'jsdom';
import { build, createServer, type Plugin } from 'vite';
import { voiceAssetUrls } from '@voiceroom/call/voice-assets';
import { GRAPHITE_BACKGROUND, themeVariables, type ThemeSeed } from '@voiceroom/ui-kit/theme-colors';
import { WHATS_NEW_SLIDES } from '@/features/home/model/whats-new';
import { SAFE_MODE_KEY, THEMES_STORAGE_KEY, THEME_STORAGE_KEY } from '@/shared/theme/startup-splash';

import {
  bundleStartupSplash,
  cspMetaPlugin,
  metaPolicy,
  startupSplashHref,
  startupSplashHtml,
  transformEarlyStylesheet,
  versionFile,
  voiceAssetDirectory,
  voiceAssetVersion
} from '../scripts/deploy-contract.ts';
import { buildHeaderPolicy, readMetaPolicy } from '../scripts/emit-caddy-csp.ts';

const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

interface SplashPaint {
  background: string;
  surface: string;
  themeColor: string;
  vrBg: string;
  vrSurface: string;
}

/** Runs the classic splash script against its own document, the way the browser would. */
function runSplash(code: string, prepare: (dom: JSDOM) => void, url = 'https://voiceroom.test/app'): SplashPaint {
  const dom = new JSDOM(
    '<!doctype html><html><head><meta name="theme-color" content="#131416"></head><body></body></html>',
    { url, runScripts: 'outside-only' }
  );
  prepare(dom);
  dom.window.eval(code);
  const root = dom.window.document.documentElement;
  const meta = dom.window.document.querySelector('meta[name="theme-color"]');
  return {
    background: root.style.getPropertyValue('--splash-bg'),
    surface: root.style.getPropertyValue('--splash-surface'),
    themeColor: meta?.getAttribute('content') ?? '',
    vrBg: root.style.getPropertyValue('--vr-bg'),
    vrSurface: root.style.getPropertyValue('--vr-surface-3')
  };
}

function saveSplashTheme(dom: JSDOM, id: string, name: string, seed: ThemeSeed, css = ''): void {
  dom.window.localStorage.setItem(THEME_STORAGE_KEY, id);
  dom.window.localStorage.setItem(THEMES_STORAGE_KEY, JSON.stringify([{ id, name, css, seed }]));
}

function assertSplash(paint: SplashPaint, seed: ThemeSeed): void {
  const variables = themeVariables(seed);
  const background = variables['--vr-bg'];
  const surface = variables['--vr-surface-3'];
  assert.equal(paint.background, background);
  assert.equal(paint.surface, surface);
  assert.equal(paint.themeColor, background);
  assert.equal(paint.vrBg, '');
  assert.equal(paint.vrSurface, '');
}
const widgetRoot = join(webRoot, '..', 'widget');
const mediaPaths = [
  '/audio-gate.worklet.js',
  '/desktop-audio-source.worklet.js',
  '/rnnoise/rnnoise.mjs',
  '/rnnoise/rnnoise.wasm',
  '/rnnoise/rnnoise.worklet.js'
];

test('the meta policy quotes keywords, not schemes, and leaves out what a meta tag ignores', () => {
  const policy = metaPolicy({
    'default-src': ['self'],
    'connect-src': ['self', 'wss:', 'wss://lk.example.com'],
    'frame-ancestors': ['none'],
    'script-src': ['self', 'wasm-unsafe-eval'],
    'img-src': []
  });
  assert.equal(
    policy,
    "default-src 'self'; connect-src 'self' wss: wss://lk.example.com; script-src 'self' 'wasm-unsafe-eval'"
  );
});

test('version.json has the shape SvelteKit writes, so open tabs of either build can read it', () => {
  assert.deepEqual(JSON.parse(versionFile('1793024058890')), { version: '1793024058890' });
});

const STYLE_PAGE = `<!doctype html>
<html lang="ru">
  <head>
    <meta charset="utf-8">
    <meta http-equiv="content-security-policy" content="style-src 'self'">
  </head>
  <body></body>
</html>`;

function styleBundle(originalFileNames: string[]) {
  return {
    'main.css': {
      type: 'asset',
      fileName: '_app/immutable/main-abc.css',
      originalFileName: originalFileNames[0] ?? null,
      originalFileNames
    },
    'route.css': {
      type: 'asset',
      fileName: '_app/immutable/route-def.css',
      originalFileName: 'src/features/home/home.scss',
      originalFileNames: ['src/features/home/home.scss']
    }
  };
}

test('the build announces the main stylesheet without blocking first paint', () => {
  const plugins: readonly Plugin<unknown>[] = cspMetaPlugin({});
  assert.equal(plugins[0]?.name, 'voiceroom-csp-meta');
  const early = plugins[1];
  assert.equal(early?.name, 'voiceroom-early-stylesheet');
  assert.equal(early?.apply, 'build');
  const hook = early?.transformIndexHtml;
  assert.ok(hook && typeof hook !== 'function' && hook.order === 'post');
  const splashPlugin = plugins[2];
  assert.equal(splashPlugin?.name, 'voiceroom-startup-splash');
  const splashHook = splashPlugin?.transformIndexHtml;
  assert.ok(splashHook && typeof splashHook !== 'function' && splashHook.order === 'post');
  const html = transformEarlyStylesheet(STYLE_PAGE, '/', styleBundle(['src/styles/main.scss']));
  const tag = '<link rel="preload" as="style" crossorigin href="/_app/immutable/main-abc.css">';
  assert.equal(html.includes(tag), true);
  assert.equal(html.split(tag).length, 2);
  assert.ok(html.indexOf('content-security-policy') < html.indexOf(tag));
  assert.equal(html.includes('content="style-src \'self\'"'), true);
  assert.equal(html.includes('rel="stylesheet"'), false);
  assert.equal(html.includes('route-def.css'), false);
  assert.equal(transformEarlyStylesheet(html, '/', styleBundle(['src/styles/main.scss'])), html);

  const queried = transformEarlyStylesheet(STYLE_PAGE, '/', styleBundle(['E:/app/src/styles/main.scss?direct']));
  assert.equal(queried.includes('href="/_app/immutable/main-abc.css"'), true);
  const windows = transformEarlyStylesheet(STYLE_PAGE, '/', styleBundle(['src\\styles\\main.scss']));
  assert.equal(windows.includes('href="/_app/immutable/main-abc.css"'), true);
  const nested = transformEarlyStylesheet(STYLE_PAGE, '/voice/', styleBundle(['src/styles/main.scss']));
  assert.equal(nested.includes('href="/voice/_app/immutable/main-abc.css"'), true);
  assert.equal(transformEarlyStylesheet(STYLE_PAGE, './', styleBundle(['src/styles/main.scss'])), STYLE_PAGE);
  assert.equal(transformEarlyStylesheet(STYLE_PAGE, '/', undefined), STYLE_PAGE);
  assert.equal(transformEarlyStylesheet(STYLE_PAGE, '/', styleBundle(['src/features/other.scss'])), STYLE_PAGE);
});

test('the splash script address follows the page base and is inserted once, before the body', () => {
  const file = '_app/immutable/startup-splash-abcdefgh.js';
  assert.equal(startupSplashHref('/', file), `/${file}`);
  assert.equal(startupSplashHref('/voice/', file), `/voice/${file}`);
  assert.equal(startupSplashHref('/voice', file), `/voice/${file}`);
  assert.equal(startupSplashHref('./', file), `./${file}`);
  assert.equal(startupSplashHref('', file), `./${file}`);

  const page = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <meta http-equiv="content-security-policy" content="script-src 'self' 'wasm-unsafe-eval'">
  </head>
  <body></body>
</html>`;
  const href = '/_app/immutable/startup-splash-$&.js';
  const html = startupSplashHtml(page, href);
  const tag = `<script src="${href}"></script>`;
  assert.equal(html.includes(tag), true);
  assert.equal(html.split(tag).length, 2);
  const script = html.indexOf(tag);
  assert.ok(html.indexOf('content-security-policy') < script);
  assert.ok(script < html.indexOf('</head>'));
  assert.ok(script < html.indexOf('<body'));
  assert.equal(startupSplashHtml(html, href), html);
  assert.equal(/<script\b[^>]*\b(?:async|defer|type)=/.test(html), false);
});

test('the built startup splash script paints the saved theme and nothing else', async () => {
  const splash = await bundleStartupSplash(webRoot);
  const gzip = gzipSync(Buffer.from(splash.code)).length;
  assert.ok(gzip < 3072, `startup splash script gzips to ${gzip} bytes`);
  assert.match(splash.fileName, /^_app\/immutable\/startup-splash-[A-Za-z0-9_-]+\.js$/);

  const custom: ThemeSeed = {
    accent: '#ff9e6d',
    background: '#1d1222',
    radius: 14,
    overrides: { bg: '#221018', surface3: '#3a2438' }
  };
  assertSplash(
    runSplash(splash.code, (dom) => saveSplashTheme(dom, 'custom-startup', 'Sunset', custom)),
    custom
  );

  const corrupt = runSplash(splash.code, (dom) => {
    dom.window.localStorage.setItem(THEMES_STORAGE_KEY, '{');
    dom.window.localStorage.setItem(THEME_STORAGE_KEY, 'custom-startup');
  });
  assert.equal(corrupt.background, '');
  assert.equal(corrupt.surface, '');
  assert.equal(corrupt.themeColor, '#131416');
  assert.equal(corrupt.vrBg, '');

  const old = runSplash(splash.code, (dom) => {
    dom.window.localStorage.setItem(THEMES_STORAGE_KEY, JSON.stringify({ themes: [] }));
    dom.window.localStorage.setItem(THEME_STORAGE_KEY, 'nope');
  });
  assert.equal(old.background, '');

  const safe = runSplash(
    splash.code,
    (dom) => saveSplashTheme(dom, 'custom-startup', 'Sunset', custom),
    'https://voiceroom.test/app?safe=1'
  );
  assert.equal(safe.background, '');
  assert.equal(safe.themeColor, '#131416');

  const flagged = runSplash(splash.code, (dom) => {
    dom.window.sessionStorage.setItem(SAFE_MODE_KEY, '1');
    saveSplashTheme(dom, 'custom-startup', 'Sunset', custom);
  });
  assert.equal(flagged.background, '');

  const denied = runSplash(splash.code, (dom) => {
    saveSplashTheme(dom, 'custom-startup', 'Sunset', custom);
    dom.window.Storage.prototype.getItem = () => {
      throw new dom.window.DOMException('denied', 'SecurityError');
    };
  });
  assert.equal(denied.background, '');
  assert.equal(denied.vrBg, '');

  const preset = runSplash(splash.code, (dom) => {
    dom.window.localStorage.setItem(THEME_STORAGE_KEY, 'graphite-volt');
  });
  assert.equal(preset.background, '');

  const ice: ThemeSeed = { accent: '#66d5f7', background: GRAPHITE_BACKGROUND, radius: 10, overrides: {} };
  const untouched = runSplash(splash.code, (dom) => saveSplashTheme(dom, 'graphite-ice', 'Ночь', ice, 'body {}'));
  assert.equal(untouched.background, '');
  assert.equal(untouched.themeColor, '#131416');

  const modified: ThemeSeed = { ...ice, background: '#1d1222' };
  assertSplash(
    runSplash(splash.code, (dom) => saveSplashTheme(dom, 'graphite-ice', 'Graphite Ice', modified)),
    modified
  );
});

test('generated RNNoise worklet is reproducible and changes the cache-busting voice asset version', () => {
  execFileSync(process.execPath, [join(webRoot, 'scripts/build-rnnoise-worklet.ts'), '--check']);
  const publicDir = mkdtempSync(join(tmpdir(), 'voice-assets-'));
  try {
    mkdirSync(join(publicDir, 'rnnoise'));
    for (const path of mediaPaths) {
      copyFileSync(join(voiceAssetDirectory, path), join(publicDir, path));
    }
    const newVersion = voiceAssetVersion(publicDir);
    copyFileSync(
      join(webRoot, 'test/fixtures/rnnoise-old.worklet.js.txt'),
      join(publicDir, 'rnnoise/rnnoise.worklet.js')
    );
    const oldVersion = voiceAssetVersion(publicDir);
    assert.notEqual(newVersion, oldVersion);
    assert.equal(newVersion, voiceAssetVersion());
  } finally {
    rmSync(publicDir, { recursive: true, force: true });
  }
});

// Replacement patterns in String.replace must reach the page as written.
const livekitDomain = "lk$&x$'y.example.com";
const deployContractMode = process.env.WEB_DEPLOY_CONTRACT;

function verifyDeployArtifacts(outDir: string) {
  const html = readFileSync(join(outDir, 'index.html'), 'utf8');
  assert.ok(readMetaPolicy(html).includes(`wss://${livekitDomain}`));
  const policy = buildHeaderPolicy(readMetaPolicy(html));
  assert.match(policy, /script-src 'self' 'wasm-unsafe-eval'/);
  assert.match(policy, /media-src 'self'/);
  // The policy governs only what follows it.
  const meta = html.indexOf('http-equiv="content-security-policy"');
  assert.ok(meta !== -1);
  assert.ok(meta < html.indexOf('<script'), 'the CSP meta must come before the first <script');
  const preload = html.search(/<link\s+rel="modulepreload"/);
  if (preload !== -1) assert.ok(meta < preload, 'the CSP meta must come before the modulepreload links');
  assert.match(html, /<script type="module" crossorigin src="\/_app\/immutable\/[^"]+\.js"><\/script>/);
  const splashMatch = html.match(/<script src="(\/_app\/immutable\/startup-splash-[A-Za-z0-9_-]+\.js)"><\/script>/);
  assert.ok(splashMatch, 'a classic startup splash script');
  const splashHref = splashMatch?.[1];
  assert.ok(splashHref);
  const splashAt = html.indexOf(`<script src="${splashHref}"></script>`);
  assert.ok(meta < splashAt, 'the CSP meta must come before the splash script');
  assert.ok(splashAt < html.indexOf('</head>'), 'the splash script stays in the head');
  assert.ok(splashAt < html.indexOf('<body'), 'the splash script comes before the body');
  const builtSeed: ThemeSeed = {
    accent: '#ff9e6d',
    background: '#1d1222',
    radius: 14,
    overrides: { bg: '#221018', surface3: '#3a2438' }
  };
  assertSplash(
    runSplash(readFileSync(join(outDir, '_app', 'immutable', basename(splashHref)), 'utf8'), (dom) =>
      saveSplashTheme(dom, 'custom-startup', 'Sunset', builtSeed)
    ),
    builtSeed
  );
  assert.match(html, /var\(--splash-bg, oklch\(15\.5% 0\.005 260\)\)/);
  assert.match(html, /var\(--splash-surface, oklch\(24% 0\.006 260\)\)/);
  assert.ok(
    readMetaPolicy(html)
      .split(';')
      .map((part) => part.trim())
      .includes("script-src 'self' 'wasm-unsafe-eval'")
  );

  const version: unknown = JSON.parse(readFileSync(join(outDir, '_app', 'version.json'), 'utf8'));
  assert.ok(typeof version === 'object' && version !== null && 'version' in version);
  assert.match(String(version.version), /^\d+$/);

  const immutable = readdirSync(join(outDir, '_app', 'immutable'));
  assert.ok(immutable.includes(basename(splashHref)), splashHref);
  assert.ok(immutable.some((file) => file.endsWith('.js')));
  // The update check compares the file against the id compiled into the bundle.
  const bundle = immutable
    .filter((file) => file.endsWith('.js'))
    .map((file) => readFileSync(join(outDir, '_app', 'immutable', file), 'utf8'))
    .join('\n');
  assert.ok(bundle.includes(String(version.version)), 'the bundle carries the build id of version.json');
  const stylePreloads = [
    ...html.matchAll(/<link rel="preload" as="style" crossorigin href="(\/_app\/immutable\/[^"]+\.css)">/g)
  ];
  assert.equal(stylePreloads.length, 1, 'the main stylesheet is announced once and is not a render-blocking link');
  const styleHref = stylePreloads[0]?.[1];
  assert.ok(styleHref);
  assert.ok(meta < html.indexOf('rel="preload" as="style"'), 'the CSP meta must come before the stylesheet preload');
  assert.ok(immutable.includes(basename(styleHref)), styleHref);
  // The entry requests this exact file, so the preload and the stylesheet are one fetch.
  assert.ok(bundle.includes(basename(styleHref)), styleHref);
  assert.equal(html.includes(`rel="stylesheet" crossorigin href="${styleHref}"`), false);

  // Fonts are named by content, so the year-long cache of that directory holds for them.
  assert.ok(
    immutable.some((file) => /^onest-cyrillic-.+.woff2$/.test(file)),
    'a hashed font'
  );
  assert.ok(!readdirSync(outDir).includes('fonts'), 'no font under a fixed name');
  // The audio files keep fixed names; their addresses carry a content hash.
  const audioVersion = voiceAssetVersion();
  assert.ok(bundle.includes(`?v=${audioVersion}`), 'the bundle carries the audio files version');
  assert.equal(voiceAssetVersion(outDir), audioVersion, 'the query names the exact deployed bytes');
  assert.deepEqual(
    Object.values(voiceAssetUrls(audioVersion)),
    mediaPaths.map((path) => `${path}?v=${audioVersion}`)
  );
  for (const url of Object.values(voiceAssetUrls(audioVersion))) {
    assert.ok(bundle.includes(url), `the browser receives ${url}`);
  }
  assert.deepEqual(
    readFileSync(join(outDir, 'rnnoise', 'LICENSE')),
    readFileSync(join(voiceAssetDirectory, 'rnnoise', 'LICENSE'))
  );

  // The page has something to show before its code arrives, and the app mounts over it.
  assert.match(html, /<div id="app"><div class="boot-splash"/);
  // The largest files come compressed ahead, at a strength too slow for each request.
  const entryUrl = html.match(/<script type="module" crossorigin src="(\/_app\/immutable\/[^"]+\.js)"><\/script>/)?.[1];
  assert.ok(entryUrl, 'the page declares its actual immutable module entry');
  const entry = basename(entryUrl);
  assert.ok(entry && immutable.includes(`${entry}.br`) && immutable.includes(`${entry}.gz`), 'a compressed entry');
  const entryPath = join(outDir, '_app', 'immutable', entry);
  assert.deepEqual(brotliDecompressSync(readFileSync(`${entryPath}.br`)), readFileSync(entryPath));
  assert.ok(statSync(`${entryPath}.br`).size < statSync(`${entryPath}.gz`).size);
  assert.ok(readdirSync(join(outDir, 'rnnoise')).includes('rnnoise.wasm.br'));

  // Web push: one self-contained module at the root, as SvelteKit emitted it.
  const serviceWorker = readFileSync(join(outDir, 'service-worker.js'), 'utf8');
  assert.ok(serviceWorker.includes('showNotification'));
  assert.doesNotMatch(serviceWorker, /(^|[;}])\s*import[\s{*]/m);
  // public/ is served from the root, next to index.html.
  assert.ok(readdirSync(outDir).includes('voiceroom-icon.svg'));
  assert.match(html, /rel="manifest" href="\/manifest\.json"/);
  for (const file of ['manifest.json', 'apple-touch-icon.png', 'voiceroom-icon-192.png']) {
    assert.ok(readdirSync(outDir).includes(file), file);
  }
  assert.ok(readdirSync(join(outDir, 'rnnoise')).includes('rnnoise.wasm'));
  for (const { video, poster } of WHATS_NEW_SLIDES ?? []) {
    if (video) assert.ok(statSync(join(outDir, video)).size > 0, video);
    assert.ok(statSync(join(outDir, poster)).size > 0, poster);
  }
}

// CI verifies the regular build in its build job. Local runs use a temporary build.
async function verifyProductionBuild(root: string, verify: (outDir: string) => void) {
  if (deployContractMode === 'built') {
    verify(join(root, 'dist'));
    return;
  }
  const outDir = mkdtempSync(join(tmpdir(), 'deploy-build-'));
  vi.stubEnv('LIVEKIT_DOMAIN', livekitDomain);
  // Vitest's test environment would leave import.meta.env.PROD false.
  vi.stubEnv('NODE_ENV', 'production');
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  try {
    await build({ root, logLevel: 'silent', build: { outDir, emptyOutDir: true } });
    verify(outDir);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

test.skipIf(deployContractMode === 'checked')(
  'a production web build keeps the deployment contract',
  { timeout: 60_000 },
  () => verifyProductionBuild(webRoot, verifyDeployArtifacts)
);

function verifyWidgetArtifacts(outDir: string) {
  const html = readFileSync(join(outDir, 'embed', 'v1', 'index.html'), 'utf8');
  const policy = buildHeaderPolicy(readMetaPolicy(html), undefined, 'https:');
  assert.match(policy, /frame-ancestors https:/);
  assert.match(policy, /script-src 'self' 'wasm-unsafe-eval'/);
  assert.match(policy, /connect-src 'self' wss:\/\/\{\$LIVEKIT_DOMAIN\}/);
  assert.ok(html.indexOf('http-equiv="content-security-policy"') < html.indexOf('<script'));
  const entry = html.match(/src="\/(_app\/immutable\/widget\/[^"]+\.js)"/)?.[1];
  assert.ok(entry, 'a separate archive path for the frame');
  const entryPath = join(outDir, entry);
  assert.deepEqual(brotliDecompressSync(readFileSync(`${entryPath}.br`)), readFileSync(entryPath));
  assert.equal(voiceAssetVersion(outDir), voiceAssetVersion());

  const loaderPath = join(outDir, 'widget', 'v1', 'loader.js');
  const loader = readFileSync(loaderPath);
  assert.ok(loader.length > 0);
  assert.deepEqual(brotliDecompressSync(readFileSync(`${loaderPath}.br`)), loader);
}

test.skipIf(deployContractMode === 'checked')(
  'a production widget build keeps the deployment contract',
  { timeout: 60_000 },
  () => verifyProductionBuild(widgetRoot, verifyWidgetArtifacts)
);

test('the dev server serves audio and story video at browser module and fetch URLs', { timeout: 120_000 }, async () => {
  const server = await createServer({
    root: webRoot,
    logLevel: 'silent',
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] }
  });
  const http = createHttpServer(server.middlewares);
  try {
    await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
    const address = http.address();
    assert.ok(address && typeof address !== 'string');
    const getAsset = (path: string) =>
      new Promise<IncomingMessage>((resolve, reject) => {
        get(`http://127.0.0.1:${address.port}${path}`, resolve).once('error', reject);
      });
    assert.deepEqual(Object.values(voiceAssetUrls()), mediaPaths);
    for (const path of mediaPaths) {
      const request = path.endsWith('.mjs') ? `${path}?import` : path;
      const response = await getAsset(request);
      const bytes = await buffer(response);
      assert.equal(response.statusCode, 200, path);
      assert.equal(response.headers['cache-control'], 'no-cache');
      assert.equal(response.headers['content-type'], path.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
      assert.deepEqual(bytes, readFileSync(join(voiceAssetDirectory, path)));
    }
    for (const { video } of WHATS_NEW_SLIDES ?? []) {
      if (!video) continue;
      const response = await getAsset(video);
      assert.equal(response.statusCode, 200, video);
      assert.equal(response.headers['content-type'], 'video/mp4', video);
      const bytes = await buffer(response);
      assert.equal(bytes.toString('ascii', 4, 8), 'ftyp', video);
    }
    const page = await server.transformIndexHtml('/', readFileSync(join(webRoot, 'index.html'), 'utf8'));
    const devSplash = page.match(/<script src="(\/_app\/immutable\/startup-splash-[A-Za-z0-9_-]+\.js)"><\/script>/);
    assert.ok(devSplash, 'dev serves the classic splash script from the head');
    const devHref = devSplash?.[1];
    assert.ok(devHref);
    const devAt = page.indexOf(`<script src="${devHref}"></script>`);
    assert.ok(page.indexOf('content-security-policy') < devAt);
    assert.ok(devAt < page.indexOf('</head>'));
    assert.ok(devAt < page.indexOf('<body'));
    const splashResponse = await getAsset(devHref);
    const splashBytes = await buffer(splashResponse);
    assert.equal(splashResponse.statusCode, 200);
    assert.equal(splashResponse.headers['content-type'], 'text/javascript; charset=utf-8');
    assert.equal(splashResponse.headers['cache-control'], 'no-cache');
    const devSeed: ThemeSeed = { accent: '#ff9e6d', background: '#1d1222', radius: 14, overrides: {} };
    assertSplash(
      runSplash(splashBytes.toString('utf8'), (dom) => saveSplashTheme(dom, 'custom-startup', 'Sunset', devSeed)),
      devSeed
    );
  } finally {
    await new Promise<void>((resolve, reject) => http.close((error) => (error ? reject(error) : resolve())));
    await server.close();
  }
});
