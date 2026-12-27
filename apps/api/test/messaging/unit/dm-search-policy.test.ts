import assert from 'node:assert/strict';
import test from 'node:test';
import { searchSnippet, searchTerm } from '../../../src/domains/messaging/dm-search.policy.ts';

test('a search term is 2 to 100 characters after trimming', () => {
  assert.equal(searchTerm('  да '), 'да');
  assert.equal(searchTerm('a'.repeat(100)), 'a'.repeat(100));
  assert.equal(searchTerm('👍👍'), '👍👍');
  for (const value of [undefined, '', ' a ', '👍', 'a'.repeat(101), 'a\u0000b']) {
    assert.equal(searchTerm(value), null, String(value));
  }
});

test('a snippet is one line of at most 160 characters around the match', () => {
  assert.equal(searchSnippet('Привет,\n  мир', 'МИР'), 'Привет, мир');
  const long = `${'а'.repeat(500)} Игла ${'б'.repeat(500)}`;
  const snippet = searchSnippet(long, 'игла');
  assert.equal(snippet.length, 160);
  assert.ok(snippet.includes('Игла'));
  assert.ok(snippet.startsWith('…') && snippet.endsWith('…'));
  const head = searchSnippet(`Игла ${'б'.repeat(500)}`, 'игла');
  assert.ok(head.startsWith('Игла') && head.endsWith('…') && head.length <= 160);
  const tail = searchSnippet(`${'а'.repeat(500)} Игла`, 'игла');
  assert.ok(tail.startsWith('…') && tail.endsWith('Игла') && tail.length <= 160);
  const emoji = searchSnippet('😀'.repeat(200), '😀😀');
  assert.ok(emoji.isWellFormed() && emoji.length <= 160);
});
