import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { EXAMPLE_GROUPS, FULL_EXAMPLE } from '../../docs/src/data/css-examples';

const root = fileURLToPath(new URL('../', import.meta.url));
const themeModule = '/src/shared/theme/apply-theme.ts';

let server: ViteDevServer;
let origin: string;

test.use({ storageState: { cookies: [], origins: [] }, launchOptions: {} });

test.beforeAll(async () => {
  server = await createServer({
    root,
    configFile: root + 'vite.config.ts',
    optimizeDeps: { noDiscovery: true, include: ['postcss-selector-parser'] },
    server: { host: '127.0.0.1', port: 0, hmr: false }
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === 'string') throw new Error('Theme CSS test server has no port');
  origin = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await server?.close();
});

async function loadFixture(page: Page): Promise<void> {
  await page.route(origin + '/theme-fixture', async (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: await server.transformIndexHtml(
        '/theme-fixture',
        `<!doctype html>
        <html lang="en"><head><meta charset="utf-8">
        <link rel="stylesheet" href="/src/styles/main.scss">
        <style>#locked-button { animation: blink 8s linear infinite paused; }</style>
        </head><body>
        <main data-vr-part="app"><div data-vr-part="stage">
          <div class="participant" data-vr-part="participant" data-vr-state="speaking">Participant</div>
          <div data-vr-part="message" data-label="html">Message</div>
        </div></main>
        <div class="ui-overlay" id="locked" data-vr-locked data-vr-part="dialog-overlay">
          <div class="ui-dialog" data-vr-part="dialog"><button class="ui-button" id="locked-button">Close</button></div>
        </div>
        </body></html>`
      )
    })
  );
  await page.goto(origin + '/theme-fixture');
  await paint(page, '');
}

async function paint(page: Page, css: string): Promise<void> {
  await page.evaluate(
    async ({ path, css }) => {
      const theme: unknown = await import(path);
      if (typeof theme !== 'object' || !theme || !('applyTheme' in theme) || typeof theme.applyTheme !== 'function') {
        throw new Error('Theme module is missing applyTheme');
      }
      Reflect.apply(theme.applyTheme, undefined, ['graphite-ice', undefined, css]);
    },
    { path: themeModule, css }
  );
}

async function lockSnapshot(page: Page) {
  return page.locator('#locked, #locked-button').evaluateAll((nodes) =>
    nodes.map((node) => {
      const style = getComputedStyle(node);
      const properties = [
        'color',
        'font-family',
        'font-size',
        'line-height',
        '-webkit-text-fill-color',
        'visibility',
        'letter-spacing',
        'direction',
        'pointer-events',
        '--vr-accent',
        '--vr-text',
        '--font-ui',
        '--radius-16',
        '--space-12',
        '--size-32',
        '--vr-shadow-dock'
      ];
      return {
        values: Object.fromEntries(properties.map((name) => [name, style.getPropertyValue(name)])),
        frames: node
          .getAnimations()
          .map((animation) => animation.effect instanceof KeyframeEffect && animation.effect.getKeyframes())
      };
    })
  );
}

test.beforeEach(async ({ page, browser, browserName }, info) => {
  info.annotations.push({ type: 'browser', description: browserName + ' ' + browser.version() });
  await loadFixture(page);
  const supported = await page.evaluate(() => {
    const probe = new CSSStyleSheet();
    probe.replaceSync('@scope (:root) to ([data-vr-locked]) { :scope {} }');
    return probe.cssRules.length === 1;
  });
  test.skip(!supported, browserName + ' ' + browser.version() + ' has no @scope');
});

test('applies help-style recipes, including root compounds in conditional and nested rules', async ({ page }) => {
  await paint(
    page,
    `
    @keyframes speaking-pulse { 50% { box-shadow: inset 0 0 0 5px var(--vr-speaking); } }
    @media (min-width: 1px) {
      html:has([data-vr-part="stage"]), :root[lang="en"] { --vr-speaking: rgb(1, 2, 3); }
    }
    [data-vr-part="message"] { font-size: 17px; line-height: 1.5; }
    [data-vr-part="stage"] {
      background-image: radial-gradient(var(--vr-line-strong) 1px, transparent 1px);
      background-size: 22px 22px;
      background-color: rgb(12, 14, 16);
      & [data-vr-part="message"][data-label="html"] { border-radius: 21px; }
    }
    [data-vr-part="participant"][data-vr-state~="speaking"] { animation: speaking-pulse 1.2s ease-in-out infinite; }
    :root:has(#locked-button) { --lock-probe: visible; }
  `
  );
  await expect(page.locator('html')).toHaveCSS('--vr-speaking', 'rgb(1, 2, 3)');
  await expect(page.locator('html')).toHaveCSS('--lock-probe', '');
  await expect(page.locator('[data-vr-part=stage]')).toHaveCSS('background-color', 'rgb(12, 14, 16)');
  await expect(page.locator('[data-vr-part=stage]')).toHaveCSS('background-size', '22px 22px');
  await expect(page.locator('[data-vr-part=message]')).toHaveCSS('border-radius', '21px');
  await expect(page.locator('[data-vr-part=message]')).toHaveCSS('font-size', '17px');
  await expect(page.locator('[data-vr-part=participant]')).toHaveCSS('animation-name', 'speaking-pulse');
});

test('keeps the portalled dialog visible and interactive when custom CSS targets it and hides the app', async ({
  page
}) => {
  const baseline = await lockSnapshot(page);
  expect(baseline[1]?.frames.length).toBeGreaterThan(0);
  await paint(
    page,
    `
    @import url("/theme-unwanted-import.css");
    @keyframes blink { 50% { opacity: 0 !important; color: red; } }
    @media (min-width: 1px) { @keyframes blink { 50% { opacity: 0; } } }
    @property --vr-accent { syntax: '<color>'; inherits: false; initial-value: red; }
    :root {
      --vr-accent: red !important; --vr-text: red; --font-ui: monospace;
      --radius-16: 0px; --space-12: 500px; --size-32: 500px; --vr-shadow-dock: none;
      font-size: 4px !important; direction: rtl;
    }
    html, body, * { color: red !important; visibility: hidden !important; pointer-events: none; letter-spacing: 12px; }
    body { font-family: monospace; font-size: 72px; }
    [data-vr-part="app"], [data-vr-locked], #locked, #locked-button { display: none !important; }
    @layer tricky { :root, [data-vr-locked] * { font-size: 2px !important; } }
    } } #locked-button { color: red !important;
  `
  );
  await expect(page.locator('[data-vr-part=app]')).toBeHidden();
  await expect(page.locator('#locked-button')).toBeVisible();
  expect(await lockSnapshot(page)).toEqual(baseline);
  await page.locator('#locked-button').click({ trial: true });
  const css = await page.evaluate(() =>
    document.adoptedStyleSheets.flatMap((sheet) => Array.from(sheet.cssRules, (rule) => rule.cssText))
  );
  expect(css.join('\n')).not.toContain('theme-unwanted-import');
});

test('keeps every rule of the CSS examples in the public help', async ({ page }) => {
  const examples = [...EXAMPLE_GROUPS.flatMap((group) => group.examples), { title: 'Тема целиком', css: FULL_EXAMPLE }];
  const changed = await page.evaluate(
    async ({ path, examples }) => {
      const engine: unknown = await import(path);
      if (typeof engine !== 'object' || !engine || !('compileCustomCss' in engine)) return ['no compiler'];
      const compile = engine.compileCustomCss;
      if (typeof compile !== 'function') return ['no compiler'];
      // Style and keyframe rules, however deep the browser nests them.
      const count = (rules: CSSRuleList): number =>
        Array.from(rules).reduce((total, rule) => {
          const own = rule instanceof CSSStyleRule || rule instanceof CSSKeyframesRule ? 1 : 0;
          return total + own + (rule instanceof CSSGroupingRule ? count(rule.cssRules) : 0);
        }, 0);
      return examples.flatMap(({ title, css }) => {
        const written = new CSSStyleSheet();
        written.replaceSync(css);
        const result: unknown = Reflect.apply(compile, undefined, [css]);
        if (typeof result !== 'object' || !result || !('sheet' in result) || !(result.sheet instanceof CSSStyleSheet)) {
          return [title];
        }
        return count(result.sheet.cssRules) === count(written.cssRules) ? [] : [title];
      });
    },
    { path: '/src/shared/theme/custom-css.ts', examples }
  );
  expect(changed).toEqual([]);
});
