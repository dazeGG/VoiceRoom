import { expect, test } from 'vitest';
import { compileCustomCss, rewriteRootSelectors } from '@/shared/theme/custom-css';
import { customCssFits, MAX_CUSTOM_CSS_BYTES } from '@/shared/theme/custom-css-support';

test('rewrites root selectors while preserving other names, nesting and quoted values', () => {
  expect(rewriteRootSelectors('html[lang="html"], :root.theme, htmlfoo, .html, &[data-value=":root"]')).toBe(
    ':scope[lang="html"], :scope.theme, htmlfoo, .html, &[data-value=":root"]'
  );
  expect(rewriteRootSelectors('html:has(> .panel .room)')).toBe(
    ':scope:has(> .panel:where(:not([data-vr-locked], [data-vr-locked] *)) .room:where(:not([data-vr-locked], [data-vr-locked] *)))'
  );
});

test('enforces the UTF-8 limit before testing browser support', () => {
  expect(customCssFits('a'.repeat(MAX_CUSTOM_CSS_BYTES))).toBe(true);
  expect(customCssFits('é'.repeat(MAX_CUSTOM_CSS_BYTES / 2))).toBe(true);
  expect(compileCustomCss('é'.repeat(MAX_CUSTOM_CSS_BYTES / 2 + 1))).toEqual({ ok: false, reason: 'too-large' });
  expect(compileCustomCss('body { color: red }')).toEqual({ ok: false, reason: 'unsupported' });
});
