// react/product-art.data.ts is generated from the brand art by scripts/gen-product-art.mjs; the shared
// lockup, mark and byline (react/Lockup.tsx) draw from it, so a stale file is the wrong logo in every
// product. Same gate as tests/suite-heads.test.mjs holds the switcher's heads to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render, ART, BYLINE, WORDMARK } from '../scripts/gen-product-art.mjs';
import { markInTree, withPulse } from './in-tree.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// The committed file carries Pulse's art too, which only a tree with Pulse's marks can regenerate.
test('product-art.data.ts matches the committed art', { skip: !withPulse }, () => {
  assert.equal(readFileSync(join(root, 'react/product-art.data.ts'), 'utf8'), render());
});

test('every registry product has art, and every master exists', () => {
  const registry = readFileSync(join(root, '../shared/src/apps/registry.ts'), 'utf8');
  const ids = [...registry.matchAll(/^\s+id: "([a-z]+)",/gm)].map((m) => m[1]);
  for (const id of ids) {
    assert.ok(ART[id], `${id} has no art in scripts/gen-product-art.mjs`);
    for (const file of [ART[id].mark, ART[id].light, ART[id].dark].filter(Boolean).filter(markInTree)) {
      assert.ok(existsSync(join(root, file)), `${file} does not exist`);
    }
  }
  for (const file of [BYLINE.light, BYLINE.dark, WORDMARK.light, WORDMARK.ink]) {
    assert.ok(existsSync(join(root, file)), `${file} does not exist`);
  }
});

test('the art is drawn where a product can read it (data URLs, no file paths)', () => {
  const data = readFileSync(join(root, 'react/product-art.data.ts'), 'utf8');
  assert.match(data, /mark: "data:image\/svg\+xml,/);
  assert.ok(!/["']assets\//.test(data), 'the data file names a file, not its bytes');
});
