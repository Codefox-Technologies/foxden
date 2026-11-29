// react/suite-heads.data.ts is generated from the brand art by scripts/gen-suite-heads.mjs; the switcher
// draws every product's head from it, so a stale file is a wrong logo in every rail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render, HEADS } from '../scripts/gen-suite-heads.mjs';
import { withPulse } from './in-tree.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// render() draws from every product's art, and Pulse's is not in the public export: the committed file is checked where it is.
test('suite-heads.data.ts matches the committed art', { skip: !withPulse }, () => {
  assert.equal(readFileSync(join(root, 'react/suite-heads.data.ts'), 'utf8'), render());
});

test('every registry product has a head', () => {
  const registry = readFileSync(join(root, '../shared/src/apps/registry.ts'), 'utf8');
  const ids = [...registry.matchAll(/^\s+id: "([a-z]+)",/gm)].map((m) => m[1]);
  for (const id of ids) assert.ok(HEADS[id], `${id} has no head in scripts/gen-suite-heads.mjs`);
});

test('the registry copy carries no em dash', () => {
  const registry = readFileSync(join(root, '../shared/src/apps/registry.ts'), 'utf8');
  assert.ok(!/tagline: ".*—/.test(registry));
});
