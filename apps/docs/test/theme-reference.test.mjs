import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { THEME_PARTS, THEME_STATES } from '../../web/src/shared/theme/theme-parts.ts';

const readPage = (path) => readFileSync(new URL(`../dist/${path}/index.html`, import.meta.url), 'utf8');

/** The `<code>` names in one column of every table of a kind. */
function column(page, kind, index) {
  const tables = [...page.matchAll(new RegExp(`<table\\b[^>]*data-reference="${kind}"[\\s\\S]*?</table>`, 'g'))];
  return tables.flatMap(([table]) =>
    [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].flatMap(([, row]) => {
      const cell = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)][index]?.[1] ?? '';
      return [...cell.matchAll(/<code\b[^>]*>([^<]+)<\/code>/g)].map(([, name]) => name);
    })
  );
}

const sorted = (names) => [...names].sort();

test('the reference page lists every part of the user CSS contract and no other', () => {
  const page = readPage('appearance/css-reference');
  assert.deepEqual(sorted(column(page, 'parts', 0)), sorted(THEME_PARTS));
});

test('the reference page lists every state, each with parts that exist', () => {
  const page = readPage('appearance/css-reference');
  assert.deepEqual(sorted(column(page, 'states', 0)), sorted(THEME_STATES));
  for (const part of column(page, 'states', 1)) assert.ok(THEME_PARTS.includes(part), `unknown part ${part}`);
});

test('the CSS shown on the appearance pages names only parts and states that exist', () => {
  let parts = 0;
  for (const path of ['custom-css', 'css-reference', 'css-examples']) {
    // Highlighted code is split into spans and escaped, so compare its plain text.
    const text = readPage(`appearance/${path}`)
      .replace(/<[^>]+>/g, '')
      .replace(/&#x22;|&quot;|&#34;/g, '"')
      .replace(/&#x7E;|&#126;/g, '~');
    for (const [, name] of text.matchAll(/data-vr-part="([\w-]+)"/g)) {
      assert.ok(THEME_PARTS.includes(name), `${path} names an unknown part ${name}`);
      parts++;
    }
    for (const [, name] of text.matchAll(/data-vr-state~="([\w-]+)"/g)) {
      assert.ok(THEME_STATES.includes(name), `${path} names an unknown state ${name}`);
    }
  }
  assert.ok(parts > 50, 'the examples must be on the pages');
});
