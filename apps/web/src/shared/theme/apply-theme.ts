import { themeVariables, type ThemeSeed } from '@voiceroom/ui-kit/theme-colors';
import { attachCustomCss, detachCustomCss } from './custom-css-sheets';
import { THEMES } from './theme-data';

let sheet: CSSStyleSheet | undefined;
let style: HTMLStyleElement | undefined;
let lastPaint: { classId: string; declarations: string; css: string } | undefined;

function writeThemeSheet(css: string): void {
  if ('adoptedStyleSheets' in document && typeof CSSStyleSheet.prototype.replaceSync === 'function') {
    if (sheet) {
      sheet.replaceSync(css);
    } else {
      const next = new CSSStyleSheet();
      next.replaceSync(css);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, next];
      sheet = next;
    }
    return;
  }
  if (!style) {
    style = document.createElement('style');
    document.head.append(style);
  }
  style.textContent = css;
}

function removeThemeSheet(): void {
  if (sheet) {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((candidate) => candidate !== sheet);
    sheet = undefined;
  }
  style?.remove();
  style = undefined;
}

export function applyTheme(classId: string, seed?: ThemeSeed, css = ''): void {
  if (typeof document === 'undefined') return;
  const variables = seed && themeVariables(seed);
  const declarations = variables
    ? Object.entries(variables)
        .map(([name, value]) => `  ${name}: ${value};`)
        .join('\n')
    : '';
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = variables?.['--vr-bg'] ?? seed?.background ?? '#131416';
  if (
    lastPaint?.classId === classId &&
    lastPaint.declarations === declarations &&
    lastPaint.css === css &&
    document.documentElement.classList.contains(`theme--${classId}`)
  )
    return;
  lastPaint = { classId, declarations, css };
  detachCustomCss();
  const root = document.documentElement;
  for (const { id } of THEMES) root.classList.remove(`theme--${id}`);
  root.classList.add(`theme--${classId}`);

  if (variables) {
    writeThemeSheet(`:root {\n${declarations}\n}`);
  } else {
    removeThemeSheet();
  }
  attachCustomCss(css, () => {
    // The same theme painted again has to try again.
    lastPaint = undefined;
  });
}
