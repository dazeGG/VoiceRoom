import { themeVariables, type ThemeSeed } from '@voiceroom/ui-kit/theme-colors';
import { THEMES } from './theme-data';

let sheet: CSSStyleSheet | undefined;
let style: HTMLStyleElement | undefined;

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

export function applyTheme(classId: string, seed?: ThemeSeed): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  for (const { id } of THEMES) root.classList.remove(`theme--${id}`);
  root.classList.add(`theme--${classId}`);

  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (seed) {
    const variables = themeVariables(seed);
    const declarations = Object.entries(variables).map(([name, value]) => `  ${name}: ${value};`);
    writeThemeSheet(`:root {\n${declarations.join('\n')}\n}`);
    if (meta) meta.content = variables['--vr-bg'] ?? seed.background;
  } else {
    removeThemeSheet();
    if (meta) meta.content = '#131416';
  }
}
