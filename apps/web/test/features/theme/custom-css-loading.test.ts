// The compiler carries a selector parser: it must stay out of startup, and its
// late arrival must not paint over what happened meanwhile.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { freshImport } from '../../helpers/fresh-module';

const chunk = vi.hoisted(() => ({ loads: 0 }));

vi.mock('@/shared/theme/custom-css', () => {
  chunk.loads++;
  return {
    readAppCssNames: () => ({ properties: new Set(), animations: new Set(), fonts: new Set() }),
    compileCustomCss: (css: string) => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      return { ok: true, sheet };
    }
  };
});

class ConstructableSheet extends CSSStyleSheet {
  override replaceSync(css: string): void {
    while (this.cssRules.length) this.deleteRule(0);
    // jsdom parses one rule at a time, and no more is needed here.
    if (css.startsWith('body')) this.insertRule(css);
  }
}

const cssA = 'body { color: red; }';
const cssB = 'body { color: green; }';
const seed = { accent: '#ff9e6d', background: '#1d1222', radius: 14, overrides: {} };

/** The user rules on the page. */
const shown = () =>
  document.adoptedStyleSheets
    .flatMap((sheet) => Array.from(sheet.cssRules, (rule) => rule.cssText))
    .filter((rule) => rule.startsWith('body'));

const settle = async () => {
  await vi.dynamicImportSettled();
  await new Promise((resolve) => setTimeout(resolve));
};

beforeEach(() => {
  chunk.loads = 0;
  vi.stubGlobal('CSSStyleSheet', ConstructableSheet);
  Object.defineProperty(document, 'adoptedStyleSheets', { configurable: true, writable: true, value: [] });
});

afterEach(() => {
  Reflect.deleteProperty(document, 'adoptedStyleSheets');
  document.documentElement.className = '';
  localStorage.clear();
});

const load = () => freshImport(() => import('@/shared/theme/apply-theme'));

test('the themes work without the compiler until there is CSS to apply', async () => {
  const themes = await freshImport(() => import('@/shared/theme/theme.store'));
  const store = themes.useThemeStore();
  const stop = store.initTheme();
  store.add({ name: 'Sunset', seed, css: '' });
  store.preview(seed);
  await themes.preloadThemeCss();
  await settle();
  expect(chunk.loads).toBe(0);
  stop();
});

test('a stored theme with CSS has its compiler before the first paint', async () => {
  localStorage.setItem('voiceroom.theme', 'custom-1');
  localStorage.setItem('voiceroom.themes', JSON.stringify([{ id: 'custom-1', name: 'Sunset', css: cssA, seed }]));
  const themes = await freshImport(() => import('@/shared/theme/theme.store'));
  await themes.preloadThemeCss();
  const stop = themes.useThemeStore().initTheme();
  expect(shown()).toEqual([cssA]);
  stop();
});

test('the CSS follows the theme once loaded, and at once from then on', async () => {
  const { applyTheme } = await load();
  applyTheme('graphite-ice', undefined, cssA);
  expect(document.documentElement.classList.contains('theme--graphite-ice')).toBe(true);
  expect(shown()).toEqual([]);
  await settle();
  expect(shown()).toEqual([cssA]);
  applyTheme('graphite-ice', undefined, cssB);
  expect(shown()).toEqual([cssB]);
});

test.each([
  ['another theme with CSS', cssB, [cssB]],
  ['a theme without CSS, as in safe mode', '', []]
])('a late compiler does not paint over %s', async (_name, css, expected) => {
  const { applyTheme } = await load();
  applyTheme('graphite-ice', undefined, cssA);
  applyTheme('graphite-coral', undefined, css);
  await settle();
  expect(shown()).toEqual(expected);
});

test('two texts are two sheets in the given order, and a repaint keeps the order', async () => {
  const { applyTheme } = await load();
  applyTheme('graphite-ice', undefined, cssA, cssB);
  await settle();
  expect(shown()).toEqual([cssA, cssB]);
  applyTheme('graphite-coral', undefined, cssB, cssA);
  expect(shown()).toEqual([cssB, cssA]);
  applyTheme('graphite-coral', undefined, cssA);
  expect(shown()).toEqual([cssA]);
  applyTheme('graphite-coral');
  expect(shown()).toEqual([]);
});

test('stored global CSS has its compiler before the first paint, whatever the theme', async () => {
  localStorage.setItem('voiceroom.css', cssB);
  const themes = await freshImport(() => import('@/shared/theme/theme.store'));
  await themes.preloadThemeCss();
  const stop = themes.useThemeStore().initTheme();
  expect(shown()).toEqual([cssB]);
  stop();
});
