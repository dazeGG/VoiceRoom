// What the build owes the deployment (Caddyfile, Dockerfile web-build stage):
// a CSP <meta> in index.html that scripts/emit-caddy-csp.ts turns into the
// Caddy header, /_app/version.json, which open tabs poll to learn of a deploy
// and show the update notice, /service-worker.js for web push, and a classic
// startup-splash script under /_app/immutable/ so the boot splash can paint the
// saved theme before the module runs. Assets go to /_app/immutable/ through
// build.assetsDir in vite.config.ts.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { build, type Plugin } from 'vite';
import { cspMetaPlugin as createCspMetaPlugin } from '../../../scripts/build/csp-meta.ts';

export { precompressPlugin } from '../../../scripts/build/precompress.ts';
export { liveKitE2eeRedPlugin, transformLiveKitModule } from '../../../scripts/build/livekit-e2ee-red.ts';
export { metaPolicy } from '../../../scripts/build/csp-meta.ts';
export { voiceAssetDirectory, voiceAssetVersion, voiceAssetsPlugin } from '../../../scripts/build/voice-assets.ts';

type Env = Record<string, string | undefined>;

function addOrigin(sources: Set<string>, value: string | undefined) {
  const raw = String(value || '').trim();
  if (!raw) return;

  try {
    sources.add(new URL(raw).origin);
  } catch {
    // Ignore malformed optional env values; runtime validation still happens in the API.
  }
}

function liveKitConnectSources(env: Env) {
  const sources = new Set<string>();

  addOrigin(sources, env.LIVEKIT_URL);
  addOrigin(sources, env.LIVEKIT_PUBLIC_URL);

  const livekitDomain = String(env.LIVEKIT_DOMAIN || '').trim();
  if (livekitDomain) sources.add(`wss://${livekitDomain}`);

  const domain = String(env.DOMAIN || '').trim();
  if (domain) sources.add(`wss://livekit.${domain}`);

  return Array.from(sources).sort();
}

/** The page policy. The build emits no inline script, so script-src needs no hash. */
export function pageCspDirectives(env: Env = process.env): Record<string, readonly string[]> {
  return {
    'base-uri': ['none'],
    'connect-src': [
      'self',
      ...liveKitConnectSources(env),
      // The immutable web image does not know the runtime LiveKit origin.
      // Production Caddy adds a second, environment-specific CSP that
      // narrows these schemes to LIVEKIT_DOMAIN.
      'http:',
      'https:',
      'ws:',
      'wss:',
      'ws://localhost:*',
      'ws://127.0.0.1:*',
      'stun:',
      'turn:',
      'turns:'
    ],
    'default-src': ['self'],
    'font-src': ['self'],
    'form-action': ['none'],
    'frame-ancestors': ['none'],
    // blob: serves local-only previews (avatar crop) rendered via object URLs.
    'img-src': ['self', 'data:', 'blob:'],
    'media-src': ['self', 'blob:'],
    'object-src': ['none'],
    'script-src': ['self', 'wasm-unsafe-eval'],
    // Kept while components still set style attributes (positions, sizes).
    'style-src': ['self', 'unsafe-inline']
  };
}

const MAIN_STYLESHEET = /(?:^|\/)src\/styles\/main\.scss$/;

function isMainStylesheet(name: string): boolean {
  const path = name.replace(/\\/g, '/').split('?')[0] ?? '';
  return MAIN_STYLESHEET.test(path);
}

function stylesheetSources(item: {
  originalFileNames?: readonly string[];
  originalFileName?: string | null;
}): string[] {
  const names = [...(item.originalFileNames ?? [])];
  if (item.originalFileName) names.push(item.originalFileName);
  return names;
}

type StylesheetAsset = {
  type: string;
  fileName: string;
  originalFileNames?: readonly string[];
  originalFileName?: string | null;
};

/** The hashed file Vite will request for `import('./styles/main.scss')`, when the bundle has it. */
export function mainStylesheetFile(bundle: Readonly<Record<string, StylesheetAsset>> | undefined): string | undefined {
  if (!bundle) return undefined;
  for (const item of Object.values(bundle)) {
    if (item.type !== 'asset') continue;
    if (!stylesheetSources(item).some(isMainStylesheet)) continue;
    return item.fileName.replace(/^\//, '');
  }
  return undefined;
}

/**
 * Same address Vite's runtime stylesheet uses (`base + file`).
 * A relative base is resolved against the module URL, which a tag in the
 * document cannot reproduce, so those builds keep the runtime request only.
 */
export function mainStylesheetHref(base: string, fileName: string): string | undefined {
  if (base === './' || base === '') return undefined;
  const file = fileName.replace(/^\//, '');
  return base.endsWith('/') ? `${base}${file}` : `${base}/${file}`;
}

/**
 * Announce the app stylesheet while the HTML is parsed, without applying it.
 * `rel="preload"` is not render-blocking, so the inline splash can paint.
 * `crossorigin` (anonymous, the same mode as Vite's `link.crossOrigin = ""`)
 * is what makes the browser reuse this response when the entry inserts the
 * real stylesheet. An inline `onload` swap is not available: script-src has
 * no `unsafe-inline`.
 */
export function earlyStylesheetHtml(html: string, href: string): string {
  if (html.includes(`href="${href}"`)) return html;
  const tag = `<link rel="preload" as="style" crossorigin href="${href}">`;
  const policy = /<meta\s+http-equiv="content-security-policy"[^>]*>/i.exec(html)?.[0];
  if (policy) return html.replace(policy, () => `${policy}\n    ${tag}`);
  const head = /<head[^>]*>/i.exec(html)?.[0];
  if (!head) return html;
  return html.replace(head, () => `${head}\n    ${tag}`);
}

/** What the build plugin writes into index.html. Dev never calls it (`apply: 'build'`). */
export function transformEarlyStylesheet(
  html: string,
  base: string,
  bundle: Parameters<typeof mainStylesheetFile>[0]
): string {
  const file = mainStylesheetFile(bundle);
  if (!file) return html;
  const href = mainStylesheetHref(base, file);
  if (!href) return html;
  return earlyStylesheetHtml(html, href);
}

export function earlyStylesheetPlugin(): Plugin {
  let base = '/';
  return {
    name: 'voiceroom-early-stylesheet',
    apply: 'build',
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        return transformEarlyStylesheet(html, base, ctx.bundle);
      }
    }
  };
}

export function cspMetaPlugin(env: Env = process.env): Plugin[] {
  // The CSP meta is a normal hook, so it is in the HTML before these post hooks run.
  return [createCspMetaPlugin(pageCspDirectives(env)), earlyStylesheetPlugin(), startupSplashPlugin()];
}

/** The same shape SvelteKit writes, so a tab of either build reads the other's file. */
export function versionFile(version: string): string {
  return JSON.stringify({ version });
}

/** The build id: SvelteKit's default, the build time. vite.config.ts computes it once for the bundle and the file. */
export function buildVersion(): string {
  return Date.now().toString();
}

/** The released version, for people: the one of apps/web/package.json. */
export function releaseVersion(): string {
  const manifest: unknown = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  return typeof manifest === 'object' && manifest !== null && 'version' in manifest ? String(manifest.version) : '';
}

export function versionFilePlugin(version = buildVersion()): Plugin {
  return {
    name: 'voiceroom-version-file',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: '_app/version.json', source: versionFile(version) });
    }
  };
}

const SERVICE_WORKER_PATH = '/service-worker.js';

/**
 * `src/service-worker.ts` served at /service-worker.js, as SvelteKit did: one
 * self-contained module in the build, the transformed source on the dev server.
 * The page registers it with `type: 'module'` (push-notifications.store.ts).
 */
export function serviceWorkerPlugin(entry = 'src/service-worker.ts'): Plugin {
  let root = process.cwd();
  let outDir = 'dist';
  let isBuild = false;
  let mode = 'production';
  let failed = false;
  return {
    name: 'voiceroom-service-worker',
    configResolved(config) {
      root = config.root;
      outDir = resolve(config.root, config.build.outDir);
      isBuild = config.command === 'build';
      mode = config.mode;
    },
    buildEnd(error) {
      failed = Boolean(error);
    },
    configureServer(server) {
      server.middlewares.use(SERVICE_WORKER_PATH, (_request, response, next) => {
        server
          .transformRequest(`/${entry}`)
          .then((result) => {
            if (!result) {
              next();
              return;
            }
            response.setHeader('Content-Type', 'text/javascript');
            response.end(result.code);
          })
          .catch(next);
      });
    },
    async closeBundle() {
      // Same mode as the app; nothing to add to a build that failed.
      if (!isBuild || failed) return;
      await build({
        configFile: false,
        root,
        mode,
        logLevel: 'warn',
        build: {
          outDir,
          emptyOutDir: false,
          copyPublicDir: false,
          minify: true,
          lib: { entry: resolve(root, entry), formats: ['es'], fileName: () => SERVICE_WORKER_PATH.slice(1) }
        }
      });
    }
  };
}

export interface StartupSplashBundle {
  /** Minified classic script. It paints on load and imports nothing. */
  code: string;
  /** Path under the build root, content-hashed so /_app/immutable/ can cache it for a year. */
  fileName: string;
}

const STARTUP_SPLASH_ENTRY = 'src/shared/theme/startup-splash-entry.ts';
let cachedSplash: Promise<StartupSplashBundle> | undefined;

function splashSource(built: Awaited<ReturnType<typeof build>>): string {
  const group = Array.isArray(built) ? built[0] : built;
  if (!group || !('output' in group)) throw new Error('startup splash bundle has no script');
  for (const item of group.output) {
    if (item.type === 'chunk' && item.code) return item.code;
  }
  throw new Error('startup splash bundle has no script');
}

async function buildSplashBundle(root: string): Promise<StartupSplashBundle> {
  const built = await build({
    configFile: false,
    root,
    mode: 'production',
    logLevel: 'silent',
    publicDir: false,
    build: {
      // In memory. A real directory is set only so a failed `write` cannot empty dist.
      write: false,
      outDir: resolve(tmpdir(), 'voiceroom-startup-splash'),
      emptyOutDir: false,
      copyPublicDir: false,
      minify: true,
      sourcemap: false,
      lib: {
        entry: resolve(root, STARTUP_SPLASH_ENTRY),
        formats: ['iife'],
        name: 'vrStartupSplash',
        fileName: () => 'startup-splash.js'
      }
    }
  });
  const code = splashSource(built);
  const hash = createHash('sha256').update(code).digest('base64url').slice(0, 8);
  return { code, fileName: `_app/immutable/startup-splash-${hash}.js` };
}

/** One bundle per process until a theme module changes under the dev server. A failed build is not kept. */
export function bundleStartupSplash(root: string): Promise<StartupSplashBundle> {
  cachedSplash ??= buildSplashBundle(root).then(
    (splash) => splash,
    (error: unknown) => {
      cachedSplash = undefined;
      throw error;
    }
  );
  return cachedSplash;
}

/** Address of the splash script for a document at `base`. */
export function startupSplashHref(base: string, fileName: string): string {
  const file = fileName.replace(/^\//, '');
  if (base === './' || base === '') return `./${file}`;
  return base.endsWith('/') ? `${base}${file}` : `${base}/${file}`;
}

/**
 * A parser-blocking classic script at the end of `<head>`, after the CSP meta
 * and the stylesheet preload. No `async`, `defer` or `type=module`: it has to
 * run before the body paints, and an inline script is forbidden.
 */
export function startupSplashHtml(html: string, href: string): string {
  const tag = `<script src="${href}"></script>`;
  if (html.includes(tag)) return html;
  const head = /<\/head>/i.exec(html)?.[0];
  if (!head) return html;
  return html.replace(head, () => `    ${tag}\n  ${head}`);
}

export function startupSplashPlugin(): Plugin {
  let root = process.cwd();
  let base = '/';
  return {
    name: 'voiceroom-startup-splash',
    configResolved(config) {
      root = config.root;
      base = config.base;
    },
    configureServer(server) {
      server.watcher.on('change', (changed) => {
        if (changed.replaceAll('\\', '/').includes('/src/shared/theme/')) cachedSplash = undefined;
      });
      server.middlewares.use((request, response, next) => {
        const path = request.url?.split('?')[0] ?? '';
        if (!path.includes('/startup-splash-')) {
          next();
          return;
        }
        void bundleStartupSplash(root)
          .then((splash) => {
            if (path !== startupSplashHref(base, splash.fileName)) {
              next();
              return;
            }
            response.setHeader('Content-Type', 'text/javascript; charset=utf-8');
            response.setHeader('Cache-Control', 'no-cache');
            response.end(splash.code);
          })
          .catch(next);
      });
    },
    generateBundle() {
      return bundleStartupSplash(root).then((splash) => {
        this.emitFile({ type: 'asset', fileName: splash.fileName, source: splash.code });
      });
    },
    transformIndexHtml: {
      order: 'post',
      async handler(html) {
        const splash = await bundleStartupSplash(root);
        return startupSplashHtml(html, startupSplashHref(base, splash.fileName));
      }
    }
  };
}
