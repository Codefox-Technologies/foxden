// packages/brand/tests/storage.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

/**
 * `react/storage.ts` is the suite's one way to touch browser storage. Node
 * strips its types natively, so the module runs here as-is; the two stores are
 * swapped for fakes per test through the globals it reads lazily.
 */
const { safeLocal, safeSession, readChoice, writeChoice } = await import('../react/storage.ts');

function store() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}
const refusing = {
  getItem() { throw new Error('SecurityError'); },
  setItem() { throw new Error('QuotaExceededError'); },
  removeItem() { throw new Error('SecurityError'); },
};

test('reads and writes through to the real store', () => {
  globalThis.localStorage = store();
  assert.equal(safeLocal.set('k', 'v'), true);
  assert.equal(globalThis.localStorage.getItem('k'), 'v');
  assert.equal(safeLocal.get('k'), 'v');
  safeLocal.remove('k');
  assert.equal(safeLocal.get('k'), null);
});

test('a refused store falls back to memory and never throws', () => {
  globalThis.sessionStorage = refusing;
  assert.equal(safeSession.set('draft', 'hello'), false);
  assert.equal(safeSession.get('draft'), 'hello');
  safeSession.remove('draft');
  assert.equal(safeSession.get('draft'), null);
});

test('a missing store (SSR) reads as nothing', () => {
  delete globalThis.sessionStorage;
  assert.equal(safeSession.get('anything'), null);
});

test('a choice is believed only when it is still on offer', () => {
  globalThis.localStorage = store();
  writeChoice('view', 'board');
  assert.equal(readChoice('view', ['list', 'board']), 'board');
  assert.equal(readChoice('view', ['list', 'table']), undefined);
  writeChoice('view', null);
  assert.equal(readChoice('view', ['list', 'board']), undefined);
});
