import { compileCustomCss, readAppCssNames } from './custom-css';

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

export function attachCustomCss(css: string): void {
  if (!css) {
    text = '';
    userSheet = undefined;
    rootGuardSheet = undefined;
    guardSheet = undefined;
    return;
  }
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
