import selectorParser from 'postcss-selector-parser';

export const MAX_CUSTOM_CSS_BYTES = 1_000_000;

export function customCssFits(text: string): boolean {
  return text.length <= MAX_CUSTOM_CSS_BYTES && new TextEncoder().encode(text).length <= MAX_CUSTOM_CSS_BYTES;
}

const boundary = '[data-vr-locked]';
const scope = `@scope (:root) to (${boundary})`;
const outsideLock = selectorParser().astSync(`:where(:not(${boundary}, ${boundary} *))`).first.first;

export function rewriteRootSelectors(selector: string): string {
  return selectorParser((root) => {
    root.walkTags((tag) => {
      if (tag.namespace === undefined && tag.value.toLowerCase() === 'html') {
        tag.replaceWith(selectorParser.pseudo({ value: ':scope', spaces: tag.spaces }));
      }
    });
    root.walkPseudos((pseudo) => {
      const name = pseudo.value.toLowerCase();
      if (name === ':root') pseudo.value = ':scope';
      if (name !== ':has') return;
      // A relative selector can inspect nodes beyond the scope limit. Require
      // each of its compounds to match outside the locked subtree.
      for (const relative of pseudo.nodes) {
        const nodes = [...relative.nodes];
        for (const [index, node] of nodes.entries()) {
          if (node.type !== 'combinator' && (index === nodes.length - 1 || nodes[index + 1]?.type === 'combinator')) {
            relative.insertAfter(node, outsideLock.clone());
          }
        }
      }
    });
  }).processSync(selector);
}

interface AppNames {
  properties: ReadonlySet<string>;
  animations: ReadonlySet<string>;
  fonts: ReadonlySet<string>;
}

type GlobalRule = CSSKeyframesRule | CSSFontFaceRule | CSSPropertyRule;
type RuleList = Pick<CSSGroupingRule, 'cssRules' | 'deleteRule'>;

function globalRule(rule: CSSRule): rule is GlobalRule {
  return (
    rule instanceof CSSKeyframesRule ||
    rule instanceof CSSFontFaceRule ||
    (typeof CSSPropertyRule !== 'undefined' && rule instanceof CSSPropertyRule)
  );
}

function fontName(rule: CSSFontFaceRule): string {
  return rule.style
    .getPropertyValue('font-family')
    .replace(/^['"]|['"]$/g, '')
    .toLowerCase();
}

export function readAppCssNames(): AppNames {
  const properties = new Set<string>();
  const animations = new Set<string>();
  const fonts = new Set<string>();
  function collect(rules: CSSRuleList): void {
    for (const rule of rules) {
      if (rule instanceof CSSKeyframesRule) animations.add(rule.name);
      if (rule instanceof CSSFontFaceRule) fonts.add(fontName(rule));
      if ('cssRules' in rule && rule.cssRules instanceof CSSRuleList) collect(rule.cssRules);
    }
  }
  for (const sheet of document.styleSheets) {
    try {
      for (const rule of sheet.cssRules) {
        for (const [name] of rule.cssText.matchAll(/--[\w-]+/g)) properties.add(name);
      }
      collect(sheet.cssRules);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'SecurityError')) throw error;
    }
  }
  return { properties, animations, fonts };
}

function clashes(rule: GlobalRule, names: AppNames): boolean {
  if (rule instanceof CSSKeyframesRule) return names.animations.has(rule.name);
  if (rule instanceof CSSFontFaceRule) return names.fonts.has(fontName(rule));
  return names.properties.has(rule.name);
}

function globalGroup(rule: CSSGroupingRule): string | undefined {
  if (rule instanceof CSSMediaRule) return `@media ${rule.conditionText}`;
  if (rule instanceof CSSSupportsRule) return `@supports ${rule.conditionText}`;
  if (rule instanceof CSSLayerBlockRule) return rule.name ? `@layer ${rule.name}` : '@layer';
  return undefined;
}

function prepareRules(list: RuleList, names: AppNames, allowGlobals: boolean): string[] {
  const globals: string[] = [];
  for (let index = list.cssRules.length - 1; index >= 0; index--) {
    const rule = list.cssRules[index];
    if (!rule) continue;
    if (globalRule(rule)) {
      if (allowGlobals && !clashes(rule, names)) globals.push(rule.cssText);
      list.deleteRule(index);
    } else if (rule instanceof CSSStyleRule) {
      try {
        const original = rule.selectorText;
        const rewritten = rewriteRootSelectors(original);
        rule.selectorText = rewritten;
        if (original !== rewritten && rule.selectorText === original) {
          list.deleteRule(index);
          continue;
        }
      } catch {
        list.deleteRule(index);
        continue;
      }
      prepareRules(rule, names, false);
    } else if (
      rule instanceof CSSGroupingRule &&
      /^@(?:media|supports|container|layer|starting-style)\b/i.test(rule.cssText)
    ) {
      const group = allowGlobals ? globalGroup(rule) : undefined;
      const declarations = prepareRules(rule, names, group !== undefined);
      if (group && declarations.length) globals.push(`${group} {\n${declarations.join('\n')}\n}`);
    } else if (!/^@layer\s[^{}]+;$/.test(rule.cssText) && !('style' in rule && !rule.cssText.startsWith('@'))) {
      // Keep bare nested declarations. Drop other at-rules, including nested scopes.
      list.deleteRule(index);
    }
  }
  return globals.reverse();
}

export type CustomCssResult = { ok: true; sheet: CSSStyleSheet } | { ok: false; reason: 'unsupported' | 'too-large' };

export function compileCustomCss(text: string, names?: AppNames): CustomCssResult {
  if (!customCssFits(text)) return { ok: false, reason: 'too-large' };
  if (
    typeof CSSStyleSheet === 'undefined' ||
    !('adoptedStyleSheets' in document) ||
    typeof CSSStyleSheet.prototype.replaceSync !== 'function'
  )
    return { ok: false, reason: 'unsupported' };
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`${scope} { :scope { color: red } }`);
  if (!(sheet.cssRules[0] instanceof CSSGroupingRule) || sheet.cssRules[0].cssRules.length !== 1) {
    return { ok: false, reason: 'unsupported' };
  }
  const parsed = new CSSStyleSheet();
  parsed.replaceSync(text);
  const globals = prepareRules(parsed, names ?? readAppCssNames(), true);
  const rules = Array.from(parsed.cssRules, (rule) => rule.cssText);
  sheet.replaceSync(`${globals.join('\n')}\n${scope} {\n${rules.join('\n')}\n}`);
  return { ok: true, sheet };
}
