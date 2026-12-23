// A compiler that could not be fetched, say right after a deploy or offline. It
// has a file of its own: a mocked module that loaded once never fails again.
import { expect, test, vi } from 'vitest';
import { applyTheme } from '@/shared/theme/apply-theme';
import { muteWarnings } from '../../helpers/fresh-module';

const chunk = vi.hoisted(() => ({ loads: 0 }));

vi.mock('@/shared/theme/custom-css', () => {
  if (chunk.loads++ === 0) throw new TypeError('Failed to fetch dynamically imported module');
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

test('a failed load leaves the theme and is tried again by a later paint', async () => {
  muteWarnings();
  vi.stubGlobal('CSSStyleSheet', ConstructableSheet);
  Object.defineProperty(document, 'adoptedStyleSheets', { configurable: true, writable: true, value: [] });
  const css = 'body { color: red; }';
  const shown = () =>
    document.adoptedStyleSheets
      .flatMap((sheet) => Array.from(sheet.cssRules, (rule) => rule.cssText))
      .filter((rule) => rule.startsWith('body'));
  const settle = async () => {
    await vi.dynamicImportSettled();
    await new Promise((resolve) => setTimeout(resolve));
  };

  applyTheme('graphite-ice', undefined, css);
  await settle();
  expect(document.documentElement.classList.contains('theme--graphite-ice')).toBe(true);
  expect(shown()).toEqual([]);

  applyTheme('graphite-ice', undefined, css);
  await settle();
  expect(shown()).toEqual([css]);
  expect(chunk.loads).toBe(2);
});
