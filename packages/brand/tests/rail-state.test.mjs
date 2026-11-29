// packages/brand/tests/rail-state.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isGroupOpen,
  isPathActive,
  paneDrag,
  paneKeyStep,
  pickActive,
  railKeys,
  parseFlag,
  parseList,
  parseNumber,
  SNAP,
  toggleIn,
} from '../react/rail-state.ts';

/**
 * The rail's pure half (react/rail-state.ts): what Rail.tsx and PaneHandle.tsx
 * store, read back and compute. Imported as TypeScript directly — Node strips
 * the types — so the module a product bundles is the module tested here.
 */

test('keys keep the collapsed key every product already wrote', () => {
  assert.equal(railKeys('corsac:sidebar').collapsed, 'corsac:sidebar-collapsed');
  assert.equal(railKeys('pampas:sidebar').collapsed, 'pampas:sidebar-collapsed');
  assert.equal(railKeys('communications:rail').collapsed, 'communications:rail-collapsed');
  // Communications' PaneHandle stored the rail width here before the move.
  assert.equal(railKeys('communications:rail').width, 'communications:rail-width');
});

test('stored values parse back defensively', () => {
  assert.equal(parseFlag('1'), true);
  assert.equal(parseFlag(null), false);
  assert.equal(parseNumber('300'), 300);
  assert.equal(parseNumber('x'), null);
  assert.equal(parseNumber(null), null);
  assert.deepEqual(parseList('["a",2,"b"]'), ['a', 'b']);
  assert.deepEqual(parseList('{"a":1}'), []);
  assert.deepEqual(parseList('{'), []);
  assert.deepEqual(parseList(null), []);
});

test('toggleIn keeps insertion order', () => {
  assert.deepEqual(toggleIn(['a'], 'b'), ['a', 'b']);
  assert.deepEqual(toggleIn(['a', 'b'], 'a'), ['b']);
});

test('groups: stored list folds, defaultClosed inverts it, the icon column forces open', () => {
  assert.equal(isGroupOpen([], 'settings'), true);
  assert.equal(isGroupOpen(['settings'], 'settings'), false);
  assert.equal(isGroupOpen([], 'settings', { defaultClosed: true }), false);
  assert.equal(isGroupOpen(['settings'], 'settings', { defaultClosed: true }), true);
  assert.equal(isGroupOpen(['settings'], 'settings', { collapsed: true }), true);
});

const bounds = { min: 200, max: 360, initial: 248 };

test('resize keys step, clamp, jump and collapse', () => {
  assert.deepEqual(paneKeyStep('ArrowRight', { width: 248 }, bounds), { width: 264 });
  assert.deepEqual(paneKeyStep('ArrowRight', { width: 248, shift: true }, bounds), { width: 296 });
  assert.deepEqual(paneKeyStep('ArrowRight', { width: 350 }, bounds), { width: 360 });
  assert.deepEqual(paneKeyStep('ArrowLeft', { width: 210 }, bounds), { width: 200 });
  assert.deepEqual(paneKeyStep('ArrowLeft', { width: 210, collapsible: true }, bounds), { toggle: true });
  assert.deepEqual(paneKeyStep('ArrowRight', { width: 248, collapsed: true, collapsible: true }, bounds), { toggle: true });
  assert.deepEqual(paneKeyStep('Home', { width: 300 }, bounds), { width: 200 });
  assert.deepEqual(paneKeyStep('End', { width: 300 }, bounds), { width: 360 });
  assert.deepEqual(paneKeyStep('Enter', { width: 300, collapsible: true }, bounds), { toggle: true });
  assert.equal(paneKeyStep('Enter', { width: 300 }, bounds), null);
  assert.equal(paneKeyStep('a', { width: 300 }, bounds), null);
});

test('a drag snaps shut only past the minimum by SNAP, and only if collapsible', () => {
  assert.deepEqual(paneDrag(500, bounds, true), { shut: false, width: 360 });
  assert.deepEqual(paneDrag(200 - SNAP + 1, bounds, true), { shut: false, width: 200 });
  assert.deepEqual(paneDrag(200 - SNAP - 1, bounds, true), { shut: true });
  assert.deepEqual(paneDrag(10, bounds, false), { shut: false, width: 200 });
});

test('active paths are boundary-aware and the most specific wins', () => {
  assert.equal(isPathActive('/forms/x', '/forms'), true);
  assert.equal(isPathActive('/forms-export', '/forms'), false);
  assert.equal(isPathActive('/x', '/'), false);
  assert.equal(pickActive('/settings/people', ['/settings', '/settings/people']), '/settings/people');
  assert.equal(pickActive('/nope', ['/settings']), null);
});
