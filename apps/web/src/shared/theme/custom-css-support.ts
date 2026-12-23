// What the app has to know about custom CSS before the compiler is there. The
// compiler carries a selector parser, so it is loaded only when there is CSS.

export const MAX_CUSTOM_CSS_BYTES = 1_000_000;

export function customCssFits(text: string): boolean {
  return text.length <= MAX_CUSTOM_CSS_BYTES && new TextEncoder().encode(text).length <= MAX_CUSTOM_CSS_BYTES;
}

export const LOCKED_SELECTOR = '[data-vr-locked]';
export const CUSTOM_CSS_SCOPE = `@scope (:root) to (${LOCKED_SELECTOR})`;

/** Whether this browser can keep custom CSS out of the locked surfaces. */
export function customCssSupported(): boolean {
  if (
    typeof CSSStyleSheet === 'undefined' ||
    !('adoptedStyleSheets' in document) ||
    typeof CSSStyleSheet.prototype.replaceSync !== 'function'
  )
    return false;
  const probe = new CSSStyleSheet();
  probe.replaceSync(`${CUSTOM_CSS_SCOPE} { :scope { color: red } }`);
  return probe.cssRules[0] instanceof CSSGroupingRule && probe.cssRules[0].cssRules.length === 1;
}
