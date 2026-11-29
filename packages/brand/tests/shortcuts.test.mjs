// packages/brand/tests/shortcuts.test.mjs — the sheet is generated from the
// same grammar and letters the key handler reads, so it cannot drift from them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goToLetters } from '../react/keys.ts';
import { chordLabel, everywhere, inThePalette } from '../react/shortcuts.ts';

const pages = [{ label: 'Inbox' }, { label: 'People' }, { label: 'Knowledge' }, { label: 'Settings' }, { label: 'About' }];

test('Everywhere lists the grammar, then a g jump per destination with its letter', () => {
  const section = everywhere(goToLetters(pages), { mac: true });
  assert.equal(section.title, 'Everywhere');
  assert.deepEqual(section.rows.slice(0, 4).map((r) => r.keys), [['⌘K'], ['?'], ['/'], ['[']]);
  assert.deepEqual(
    section.rows.filter((r) => r.sequence).map((r) => `${r.keys.join(' ')} ${r.label}`),
    ['g i Go to Inbox', 'g p Go to People', 'g k Go to Knowledge', 'g s Go to Settings', 'g a Go to About'],
  );
});

test('the chord and the new-tab key follow the keyboard, and a product without a rail drops [', () => {
  assert.equal(chordLabel(false), 'Ctrl K');
  assert.equal(everywhere(new Map(), { mac: false, sidebar: false }).rows.some((r) => r.keys[0] === '['), false);
  assert.ok(inThePalette(false).rows.some((r) => r.keys[0] === 'Ctrl ↵'));
});
