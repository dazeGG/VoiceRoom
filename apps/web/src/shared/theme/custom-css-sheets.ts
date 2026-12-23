import { createLogger, errorContext } from '@/shared/log';
import type * as CustomCss from './custom-css';

type Compiler = typeof CustomCss;

const log = createLogger('theme');
let compiler: Compiler | undefined;
let loading: Promise<Compiler | undefined> | undefined;
/** The paint whose CSS belongs on screen. */
let latest = 0;

/** The compiler is loaded once; nothing is kept of a failed load, so the next call tries again. */
export function loadCustomCssCompiler(): Promise<Compiler | undefined> {
  loading ??= import('./custom-css').then(
    (loaded) => (compiler = loaded),
    (error: unknown) => {
      loading = undefined;
      log.warn('custom CSS was not loaded', errorContext(error));
      return undefined;
    }
  );
  return loading;
}

// Snapshot the page defaults at the portal boundary. Zero specificity leaves
// the locked component's own declarations in charge of its typography and layout.
// Every property a browser passes on to children is here; the e2e spec asks the
// browser for them, so a new one fails it.
const inherited = [
  '-webkit-font-smoothing',
  '-webkit-hyphenate-limit-after',
  '-webkit-hyphenate-limit-before',
  '-webkit-hyphenate-limit-lines',
  '-webkit-line-box-contain',
  '-webkit-line-break',
  '-webkit-line-grid',
  '-webkit-line-snap',
  '-webkit-locale',
  '-webkit-nbsp-mode',
  '-webkit-rtl-ordering',
  '-webkit-tap-highlight-color',
  '-webkit-text-combine',
  '-webkit-text-decoration-skip',
  '-webkit-text-size-adjust',
  '-webkit-text-stroke-width',
  'accent-color',
  'border-collapse',
  'border-spacing',
  'caption-side',
  'caret-animation',
  'caret-shape',
  'clip-rule',
  'color',
  'color-interpolation',
  'color-interpolation-filters',
  'color-rendering',
  'color-scheme',
  'cursor',
  'direction',
  'dominant-baseline',
  'dynamic-range-limit',
  'empty-cells',
  'fill',
  'fill-opacity',
  'fill-rule',
  'font-family',
  'font-feature-settings',
  'font-kerning',
  'font-language-override',
  'font-optical-sizing',
  'font-palette',
  'font-size',
  'font-size-adjust',
  'font-stretch',
  'font-style',
  'font-synthesis',
  'font-synthesis-position',
  'font-synthesis-small-caps',
  'font-synthesis-style',
  'font-synthesis-weight',
  'font-variant',
  'font-variant-alternates',
  'font-variant-caps',
  'font-variant-east-asian',
  'font-variant-emoji',
  'font-variant-ligatures',
  'font-variant-numeric',
  'font-variant-position',
  'font-variation-settings',
  'font-weight',
  'font-width',
  'forced-color-adjust',
  'hanging-punctuation',
  'hyphenate-character',
  'hyphenate-limit-chars',
  'hyphens',
  'image-orientation',
  'image-rendering',
  'interest-delay-end',
  'interest-delay-start',
  'interpolate-size',
  'letter-spacing',
  'line-break',
  'list-style',
  'list-style-image',
  'list-style-position',
  'list-style-type',
  'marker-end',
  'marker-mid',
  'marker-start',
  'math-depth',
  'math-shift',
  'math-style',
  'orphans',
  'overflow-wrap',
  'paint-order',
  'print-color-adjust',
  'quotes',
  'ruby-align',
  'ruby-overhang',
  'ruby-position',
  'scrollbar-color',
  'shape-rendering',
  'speak',
  'speak-as',
  'stroke',
  'stroke-color',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-opacity',
  'stroke-width',
  'tab-size',
  'text-align',
  'text-align-last',
  'text-anchor',
  'text-autospace',
  'text-box-edge',
  'text-combine-upright',
  'text-decoration-skip-ink',
  'text-emphasis-position',
  'text-emphasis-style',
  'text-indent',
  'text-justify',
  'text-orientation',
  'text-rendering',
  'text-shadow',
  'text-size-adjust',
  'text-spacing-trim',
  'text-transform',
  'text-underline-offset',
  'text-underline-position',
  'text-wrap-mode',
  'text-wrap-style',
  'visibility',
  'white-space',
  'white-space-collapse',
  'widows',
  'word-break',
  'word-spacing',
  'writing-mode'
];

// Values that do not depend on the page: nothing may hide, disable or make
// editable what a locked surface says, and colours follow the text's own.
const fixed: [string, string][] = [
  ['caret-color', 'auto'],
  ['text-emphasis-color', 'currentColor'],
  ['-webkit-text-fill-color', 'currentColor'],
  ['-webkit-text-stroke-color', 'currentColor'],
  ['-webkit-text-security', 'none'],
  ['-webkit-user-modify', 'read-only'],
  ['interactivity', 'auto'],
  // The overlay stays interactive while Reka disables the body.
  ['pointer-events', 'auto'],
  ['user-select', 'text'],
  // Safari knows only the prefixed name.
  ['-webkit-user-select', 'text']
];

// Custom CSS can lift an element above a dialog it does not contain. While a
// locked dialog is open, the app and the pseudo-elements of the page are kept
// under the dialogs, which all hang from <body>. A transition would outrank the
// important declaration, so it goes too.
const underDialogs = `:root:has([data-vr-locked][data-vr-part="dialog-overlay"])`;
// WebKit restyles the pseudo-elements of the root only when the root's own style
// changes, hence the property that nothing reads.
const containment = `${underDialogs} { --vr-under-dialogs: 1 !important; }
${underDialogs} #app { isolation: isolate !important; z-index: 0 !important; transition: none !important; }
${underDialogs}::before, ${underDialogs}::after, ${underDialogs} body::before, ${underDialogs} body::after { z-index: 0 !important; transition: none !important; }`;

/** What is compiled now, by its text: only a changed one is compiled again. */
let compiled = new Map<string, CSSStyleSheet | undefined>();
let userSheets: CSSStyleSheet[] = [];
let rootGuardSheet: CSSStyleSheet | undefined;
let guardSheet: CSSStyleSheet | undefined;

export function detachCustomCss(): void {
  if (!userSheets.length) return;
  document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
    (sheet) => !userSheets.includes(sheet) && sheet !== guardSheet && sheet !== rootGuardSheet
  );
}

/**
 * Adds the CSS over the current theme, in the given order: at once when the
 * compiler is here, otherwise when it arrives, unless another paint came first.
 * `failed` tells the caller that the CSS of this paint is still missing.
 */
export function attachCustomCss(texts: readonly string[], failed: () => void): void {
  const request = ++latest;
  const css = texts.filter(Boolean);
  if (!css.length) {
    compiled = new Map();
    userSheets = [];
    rootGuardSheet = undefined;
    guardSheet = undefined;
    return;
  }
  if (compiler) {
    attach(compiler, css);
    return;
  }
  void loadCustomCssCompiler().then((loaded) => {
    if (request !== latest) return;
    if (loaded) attach(loaded, css);
    else failed();
  });
}

function attach({ compileCustomCss, readAppCssNames }: Compiler, css: readonly string[]): void {
  const next: typeof compiled = new Map();
  // Each text is a sheet of its own: an unclosed bracket in one must not swallow the next.
  for (const text of css) {
    if (next.has(text)) continue;
    const result = compiled.has(text) ? undefined : compileCustomCss(text);
    next.set(text, result ? (result.ok ? result.sheet : undefined) : compiled.get(text));
  }
  compiled = next;
  userSheets = css.flatMap((text) => compiled.get(text) ?? []);
  if (!userSheets.length) return;

  const root = getComputedStyle(document.documentElement);
  const body = getComputedStyle(document.body);
  const properties = new Set(readAppCssNames().properties);
  // Computed enumeration includes the generated colour/radius tokens too.
  for (const name of Array.from(root)) if (name.startsWith('--')) properties.add(name);
  // A property the app leaves unset, so that var() takes its fallback, is unset
  // here as well: otherwise a value from custom CSS would reach the fallback's place.
  const declarations = [...properties].map((name): [string, string] => [
    name,
    body.getPropertyValue(name) || 'initial'
  ]);
  for (const name of inherited) {
    const value = body.getPropertyValue(name);
    // WebKit reports the string it takes here without its quotes.
    const unquoted = name === '-webkit-locale' && value && value !== 'auto' && !value.startsWith('"');
    declarations.push([name, unquoted ? JSON.stringify(value) : value]);
  }
  // Preserve the body's unitless line height and current-color defaults for children.
  const lineHeight =
    body.lineHeight === 'normal' ? 'normal' : String(parseFloat(body.lineHeight) / parseFloat(body.fontSize));
  declarations.push(['line-height', lineHeight], ...fixed);
  const reset = declarations
    .filter(([, value]) => value)
    .map(([name, value]) => `${name}: ${value};`)
    .join('\n');
  rootGuardSheet ??= new CSSStyleSheet();
  guardSheet ??= new CSSStyleSheet();
  // REM sizes depend on the document font size. Put its important declaration
  // in an anonymous layer before every user layer so their priorities cannot override it.
  rootGuardSheet.replaceSync(`@layer { :root { font-size: ${root.fontSize} !important; }\n${containment} }`);
  guardSheet.replaceSync(`:where([data-vr-locked]) { ${reset} }`);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, rootGuardSheet, ...userSheets, guardSheet];
}
