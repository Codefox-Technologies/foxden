// packages/brand/tests/fuzzy.test.mjs — the suite's one fuzzy matcher.
// Communications' cases (typos, accents, strict previews) and Pulse's
// (camelCase, refs, word-start look-ahead) both hold against the merged file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fold, fuzzyMatch, fuzzyScore, matchFields, rankFuzzy } from '../react/fuzzy.ts';

test('matches subsequences and rejects missing characters', () => {
  assert.notEqual(fuzzyScore('knw', 'Knowledge'), null);
  assert.equal(fuzzyScore('kz', 'Knowledge'), null);
  assert.equal(fuzzyScore('', 'Anything'), 0);
});

test('puts a substring and a name hit first', () => {
  const people = [
    { name: 'Bob Stone', preview: "about ada's refund" },
    { name: 'Ada Lovelace', preview: 'hello' },
    { name: 'Adam Brook', preview: '' },
  ];
  const by = (p) => [p.name, p.preview];
  assert.equal(rankFuzzy('ada', people, by).at(-1).name, 'Bob Stone');
  assert.equal(rankFuzzy('lovel', people, by)[0].name, 'Ada Lovelace');
  assert.deepEqual(rankFuzzy('zzz', people, (p) => [p.name]), []);
  assert.equal(rankFuzzy(' ', people, (p) => [p.name]).length, 3);
  // t, u, y appear in order across the preview, but as no substring of it.
  assert.deepEqual(rankFuzzy('tuy', [{ name: 'Maria', preview: 'status update, thank you' }], by), []);
});

test('folds case and accents without moving offsets', () => {
  assert.equal(fold('José Ñandú'), 'jose nandu');
  assert.notEqual(fuzzyScore('jose', 'José Álvarez'), null);
  assert.deepEqual(fuzzyMatch('alv', 'José Álvarez').marks, [5, 6, 7]);
});

test('forgives a typo in a longer word, but not in a short one', () => {
  assert.notEqual(fuzzyScore('recieve', 'Did you receive my form?'), null);
  assert.notEqual(fuzzyScore('northwidn', 'University of Northwind'), null);
  assert.notEqual(fuzzyScore('regsitration', 'Registration deadline'), null);
  assert.equal(fuzzyScore('hour', 'your fee'), null);
  assert.equal(fuzzyScore('librray', 'opening hours'), null);
});

test('ranks an exact hit above a typo hit, and a whole-string hit above a prefix', () => {
  assert.deepEqual(rankFuzzy('library', ['Libary hours', 'Library hours'], (r) => [r]), ['Library hours', 'Libary hours']);
  assert.deepEqual(rankFuzzy('triage', ['Triage context for CI-12', 'Triage'], (r) => [r]), ['Triage', 'Triage context for CI-12']);
});

test('lets terms land in different fields', () => {
  const rows = [
    { name: 'Hugo Salter', subject: 'What are the library opening hours?' },
    { name: 'Ellis Carver', subject: 'Hey how are you?' },
  ];
  const by = (r) => [r.name, r.subject];
  assert.deepEqual(rankFuzzy('hugo library', rows, by).map((r) => r.name), ['Hugo Salter']);
  assert.equal(rankFuzzy('salt opening', rows, by).length, 1);
  // A short secondary field (a ref) matches loosely: "ci34" is CI-34.
  assert.notEqual(matchFields('ci34 pay', ['Payments API refactor', 'CI-34']), null);
});

test('prefers a word-start occurrence for the highlight', () => {
  assert.deepEqual(fuzzyMatch('wal', 'Policy walk').marks, [7, 8, 9]);
  assert.deepEqual(fuzzyMatch('an', 'Nan Ansel').marks, [4, 5]);
  // Look ahead for a word start rather than settle mid-word.
  assert.deepEqual(fuzzyMatch('cb', 'Company board').marks, [0, 8]);
  assert.notEqual(fuzzyScore('brd', 'Company board'), null);
});

test('reads camelCase humps and letter/digit changes as word starts', () => {
  assert.deepEqual(fuzzyMatch('ga', 'getAccess').marks, [0, 3]);
  assert.ok(fuzzyScore('p2', 'Phase2') > fuzzyScore('p2', 'Paper 12x'));
});

test('highlights only what landed on the primary field', () => {
  const match = matchFields('pay ci', ['Payments API refactor', 'CI-34']);
  assert.deepEqual(match.marks, [0, 1, 2]);
  assert.deepEqual(matchFields('', ['anything']), { score: 0, marks: [] });
  assert.equal(matchFields('zzz', ['a', 'b']), null);
});
