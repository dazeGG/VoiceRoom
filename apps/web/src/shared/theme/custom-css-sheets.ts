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
const inherited = [
  'accent-color',
  'color',
  'color-scheme',
  'cursor',
  'direction',
  'fill',
  'fill-opacity',
  'fill-rule',
  'font-family',
  'font-feature-settings',
  'font-kerning',
  'font-optical-sizing',
  'font-size',
  'font-size-adjust',
  'font-stretch',
  'font-style',
  'font-synthesis',
  'font-variant',
  'font-variation-settings',
  'font-weight',
  'forced-color-adjust',
  'hyphens',
  'letter-spacing',
  'list-style',
  'overflow-wrap',
  'paint-order',
  'quotes',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'tab-size',
  'text-align',
  'text-indent',
  'text-orientation',
  'text-rendering',
  'text-shadow',
  'text-transform',
  'visibility',
  'white-space',
  'word-break',
  'word-spacing',
  'writing-mode',
  '-webkit-text-stroke-width'
];

let text = '';
let userSheet: CSSStyleSheet | undefined;
let rootGuardSheet: CSSStyleSheet | undefined;
let guardSheet: CSSStyleSheet | undefined;

export function detachCustomCss(): void {
  if (!userSheet || !document.adoptedStyleSheets.includes(userSheet)) return;
  document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
    (sheet) => sheet !== userSheet && sheet !== guardSheet && sheet !== rootGuardSheet
  );
}

/**
 * Adds the CSS over the current theme: at once when the compiler is here,
 * otherwise when it arrives, unless another paint came first. `failed` tells the
 * caller that the CSS of this paint is still missing.
 */
export function attachCustomCss(css: string, failed: () => void): void {
  const request = ++latest;
  if (!css) {
    text = '';
    userSheet = undefined;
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

function attach({ compileCustomCss, readAppCssNames }: Compiler, css: string): void {
  if (css !== text) {
    text = css;
    const result = compileCustomCss(css);
    userSheet = result.ok ? result.sheet : undefined;
  }
  if (!userSheet) return;

  const root = getComputedStyle(document.documentElement);
  const body = getComputedStyle(document.body);
  const properties = new Set(readAppCssNames().properties);
  // Computed enumeration includes the generated colour/radius tokens too.
  for (const name of Array.from(root)) if (name.startsWith('--')) properties.add(name);
  const declarations = [...properties].map((name) => [name, root.getPropertyValue(name)]);
  for (const name of inherited) declarations.push([name, body.getPropertyValue(name)]);
  // Preserve the body's unitless line height and current-color defaults for children.
  const lineHeight =
    body.lineHeight === 'normal' ? 'normal' : String(parseFloat(body.lineHeight) / parseFloat(body.fontSize));
  declarations.push(
    ['line-height', lineHeight],
    ['caret-color', 'auto'],
    ['-webkit-text-fill-color', 'currentColor'],
    ['-webkit-text-stroke-color', 'currentColor'],
    // The overlay stays interactive while Reka disables the body.
    ['pointer-events', 'auto'],
    ['user-select', 'text']
  );
  const reset = declarations
    .filter(([, value]) => value)
    .map(([name, value]) => `${name}: ${value};`)
    .join('\n');
  rootGuardSheet ??= new CSSStyleSheet();
  guardSheet ??= new CSSStyleSheet();
  // REM sizes depend on the document font size. Put its important declaration
  // in an anonymous layer before every user layer so their priorities cannot override it.
  rootGuardSheet.replaceSync(`@layer { :root { font-size: ${root.fontSize} !important; } }`);
  guardSheet.replaceSync(`:where([data-vr-locked]) { ${reset} }`);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, rootGuardSheet, userSheet, guardSheet];
}
