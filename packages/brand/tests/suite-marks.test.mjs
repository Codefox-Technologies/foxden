// packages/brand/tests/suite-marks.test.mjs
//
// react/AppSwitcher.tsx draws each product's letter mark on its registry
// colour in den ink or white, whichever reads better. That is only a promise
// if the better of the two clears 4.5:1 for every colour the registry holds —
// a new product's hue that fails both needs a darker cut, not a third ink.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contrastRatio } from '../src/contrast.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const registry = readFileSync(join(root, '../shared/src/apps/registry.ts'), 'utf8');

test('every suite mark colour holds den ink or white at 4.5:1', () => {
  const colors = [...registry.matchAll(/color: "(#[0-9A-Fa-f]{6})"/g)].map((m) => m[1]);
  assert.ok(colors.length >= 6, 'expected to find the registry colours');
  for (const color of colors) {
    const best = Math.max(contrastRatio('#221F1A', color), contrastRatio('#FFFFFF', color));
    assert.ok(best >= 4.5, `${color} holds neither den ink nor white at 4.5:1 (best ${best.toFixed(2)})`);
  }
});
