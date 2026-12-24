import { expect, test } from 'vitest';
import { themeVariables } from '@voiceroom/ui-kit/theme-colors';
import { EXAMPLE_GROUPS, FULL_EXAMPLE } from '../../../../docs/src/data/css-examples';
import { COLOR_GROUPS, OTHER_VARIABLES, PART_GROUPS, STATES } from '../../../../docs/src/data/theme-reference';
import { THEME_PARTS, THEME_STATES } from '@/shared/theme/theme-parts';

// The public help is built from these tables. The docs suite checks the built pages; this
// one fails when the app changes, which does not build the docs.

test('the help lists the parts and states of the app', () => {
  const parts: string[] = PART_GROUPS.flatMap((group) => group.parts.map(([name]) => name));
  expect(parts.sort()).toEqual([...THEME_PARTS].sort());
  expect(STATES.map(([name]) => name).sort()).toEqual([...THEME_STATES].sort());
});

test('the help lists every variable a custom theme sets', () => {
  const listed = new Set<string>([
    ...COLOR_GROUPS.flatMap((group) => group.variables.map(([name]) => name)),
    ...OTHER_VARIABLES.flatMap(([names]) => names)
  ]);
  const set = Object.keys(themeVariables({ accent: '#66d5f7', background: '#0c0d0f', radius: 10, overrides: {} }));
  expect(set.filter((name) => !listed.has(name))).toEqual([]);
});

test('the examples use only parts and states of the app', () => {
  const css = [...EXAMPLE_GROUPS.flatMap((group) => group.examples.map((example) => example.css)), FULL_EXAMPLE].join(
    '\n'
  );
  const parts = Array.from(css.matchAll(/data-vr-part="([\w-]+)"/g), (match) => match[1]);
  const states = Array.from(css.matchAll(/data-vr-state~="([\w-]+)"/g), (match) => match[1]);
  expect(parts.length).toBeGreaterThan(50);
  expect(parts.filter((name) => !THEME_PARTS.some((part) => part === name))).toEqual([]);
  expect(states.filter((name) => !THEME_STATES.some((state) => state === name))).toEqual([]);
});
