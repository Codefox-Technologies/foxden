// packages/brand/tests/overlay.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { confirmOptions, menuSeek, rove, outside, place } from '../react/overlay.ts';

/**
 * The arithmetic under react/Dialog.tsx and react/Popover.tsx. Node strips the
 * types from overlay.ts on import, which is why that file is React-free and
 * uses only erasable syntax.
 */

const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
const viewport = { width: 1000, height: 800 };

test('place: below the anchor, start-aligned, by default', () => {
  assert.deepEqual(place(rect(100, 100, 80, 30), { width: 200, height: 150 }, viewport), { top: 138, left: 100, side: 'bottom' });
});

test('place: flips to the other side when the preferred one does not fit', () => {
  const spot = place(rect(100, 700, 80, 30), { width: 200, height: 150 }, viewport);
  assert.equal(spot.side, 'top');
  assert.equal(spot.top, 700 - 8 - 150);
});

test('place: stays put when neither side fits, and clamps inside the viewport', () => {
  const spot = place(rect(100, 300, 80, 30), { width: 200, height: 780 }, viewport);
  assert.equal(spot.side, 'bottom');
  assert.equal(spot.top, 800 - 8 - 780);
});

test('place: end and center alignment, clamped off the right edge', () => {
  assert.equal(place(rect(300, 100, 80, 30), { width: 200, height: 50 }, viewport, { align: 'end' }).left, 180);
  assert.equal(place(rect(100, 100, 80, 30), { width: 200, height: 50 }, viewport, { align: 'end' }).left, 8);
  assert.equal(place(rect(400, 100, 80, 30), { width: 200, height: 50 }, viewport, { align: 'center' }).left, 340);
  assert.equal(place(rect(950, 100, 40, 30), { width: 200, height: 50 }, viewport).left, 1000 - 8 - 200);
});

test('place: a tooltip on the right flips left at the edge', () => {
  const spot = place(rect(900, 100, 60, 20), { width: 120, height: 30 }, viewport, { side: 'right', align: 'center' });
  assert.equal(spot.side, 'left');
  assert.equal(spot.left, 900 - 8 - 120);
  assert.equal(spot.top, 95);
});

test('outside: the backdrop test is geometric', () => {
  const box = rect(100, 100, 200, 100);
  assert.equal(outside(box, 50, 150), true);
  assert.equal(outside(box, 150, 150), false);
  assert.equal(outside(box, 300, 200), false);
  assert.equal(outside(box, 301, 200), true);
});

test('rove: arrows wrap, Home/End jump, nothing current enters at an end', () => {
  assert.equal(rove('ArrowDown', 3, 2), 0);
  assert.equal(rove('ArrowUp', 3, 0), 2);
  assert.equal(rove('ArrowDown', 3, -1), 0);
  assert.equal(rove('ArrowUp', 3, -1), 2);
  assert.equal(rove('End', 3, 0), 2);
  assert.equal(rove('Home', 3, 2), 0);
  assert.equal(rove('x', 3, 0), null);
  assert.equal(rove('ArrowDown', 0, -1), null);
});

test('rove without wrap clamps at both ends, as the rail does', () => {
  assert.equal(rove('ArrowDown', 3, 0, false), 1);
  assert.equal(rove('ArrowDown', 3, 2, false), 2);
  assert.equal(rove('ArrowUp', 3, 0, false), 0);
  assert.equal(rove('ArrowDown', 3, -1, false), 0);
  assert.equal(rove('ArrowUp', 3, -1, false), 2);
  assert.equal(rove('PageDown', 3, 0, false), 2);
  assert.equal(rove('Tab', 3, 0, false), null);
});

test('menuSeek: typeahead finds the next match after the current item', () => {
  const labels = ['Copy', 'Cut', 'Delete', ' Duplicate'];
  assert.equal(menuSeek(labels, 0, 'c'), 1);
  assert.equal(menuSeek(labels, 1, 'C'), 0);
  assert.equal(menuSeek(labels, -1, 'd'), 2);
  assert.equal(menuSeek(labels, 2, 'd'), 3);
  assert.equal(menuSeek(labels, 0, 'z'), null);
});

test('confirmOptions: one prompt string splits at its first question', () => {
  assert.deepEqual(confirmOptions('Void this document? Signers will no longer be able to sign it.'), {
    title: 'Void this document?',
    message: 'Signers will no longer be able to sign it.',
  });
  assert.deepEqual(confirmOptions('Delete "Q3 plan"?\n\nIt goes for good.'), { title: 'Delete "Q3 plan"?', message: 'It goes for good.' });
  assert.deepEqual(confirmOptions('Remove admin from Ada?'), { title: 'Remove admin from Ada?' });
  assert.deepEqual(confirmOptions('This cannot be undone.'), { title: 'This cannot be undone.' });
  const full = { title: 'Revoke?', confirmLabel: 'Revoke', tone: 'danger' };
  assert.equal(confirmOptions(full), full);
});

test('the den products and the consoles ask through useConfirm, never window.confirm', () => {
  // window.confirm is an OS modal: unstyleable, suppressible after a few in a
  // row, and a second blocking layer inside one of our dialogs. Arctic and
  // Pulse are phase 2 of the overlay migration and are not scanned yet.
  const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const roots = ['products/admin/apps/auth/src', 'products/corsac/app', 'products/corsac/components', 'products/crm/src',
    'products/pampas/app', 'products/pampas/components', 'products/communications/app', 'products/communications/components',
    'products/cape/app'];
  const native = /window\.confirm\(|(?<![\w.])!\s*confirm\(/;
  const offenders = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // a partial checkout has no products/
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(path);
      } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && native.test(readFileSync(path, 'utf8'))) {
        offenders.push(path.slice(repo.length + 1));
      }
    }
  };
  for (const root of roots) walk(join(repo, root));
  assert.deepEqual(offenders, [], 'use useConfirm() / guardSubmit from react/Dialog.tsx');
});

test('buffered menu typeahead finds prefixes, cycles repeated keys and resets after a pause', async () => {
  const { menuTypeahead } = await import('../react/overlay.ts');
  assert.equal(typeof menuTypeahead, 'function');
  const labels = ['Stage', 'Source', 'Status', 'Owner'];
  let state = menuTypeahead(labels, -1, 's', { text: '', at: 0 }, 1000);
  assert.equal(state.index, 0);
  state = menuTypeahead(labels, 0, 'o', state, 1100);
  assert.equal(state.index, 1);
  assert.equal(state.text, 'so');
  state = menuTypeahead(labels, 1, 's', state, 2000);
  assert.equal(state.index, 2);
  state = menuTypeahead(labels, 2, 's', state, 2100);
  assert.equal(state.index, 0);
  assert.equal(menuTypeahead(labels, 0, 't', { text: 's', at: 2000 }, 2100).index, 0);
  assert.equal(menuTypeahead([], -1, 'a', { text: '', at: 0 }, 1000).index, null);
});

test('menu defaults are captured once per identity, including false and unset values', async () => {
  const { menuChoiceDefault } = await import('../react/overlay.ts');
  assert.equal(typeof menuChoiceDefault, 'function');
  const defaults = new Map();
  assert.equal(menuChoiceDefault(defaults, 'radio:sort', 'recent'), 'recent');
  assert.equal(menuChoiceDefault(defaults, 'radio:sort', 'name'), 'recent');
  assert.equal(menuChoiceDefault(defaults, 'checkbox:drafts', false), false);
  assert.equal(menuChoiceDefault(defaults, 'checkbox:drafts', true), false);
  assert.equal(menuChoiceDefault(defaults, 'radio:owner', undefined), undefined);
  assert.equal(menuChoiceDefault(defaults, 'radio:owner', 'Maya'), undefined);
});

test('the document Escape handler ignores retained hidden panels when finding the topmost overlay', () => {
  const source = readFileSync(new URL('../react/Popover.tsx', import.meta.url), 'utf8');
  assert.ok(source.includes('.fx-popover[popover]:not([data-leaving]):not([hidden])'), 'a real panel, never a still picture drawn in the same class');
});

test('a dialog and a popover keep their own alignment, wherever they are opened from', () => {
  // A dialog opened from a right-aligned table cell inherited text-align: right for every label in it
  // (Vulpes' room item Edit dialog). The Drawer, ConfirmDialog, palette and sheet are all
  // .fx-dialog; Help, a filter's panel and a date picker are all .fx-popover.
  const ui = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'css', 'ui.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const selector of ['.fx-dialog', '.fx-popover']) {
    const at = ui.indexOf(`\n  ${selector} {`);
    assert.ok(at >= 0, `no ${selector} rule`);
    assert.match(ui.slice(at, ui.indexOf('}', at)), /text-align: start;/, selector);
  }
});
