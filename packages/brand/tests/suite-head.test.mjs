// packages/brand/tests/suite-head.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { accentOf, ICON_FILES, isIconFile, markOf, SHARE_CARD_SIZE, shareCard, suiteManifest, suiteMetadata, tileSvg } from '../react/suite-head.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const head = { name: 'Vulpes Library', description: 'Docs, versions and rooms.' };

test('the card is the house LinkedIn size', () => {
  assert.deepEqual(SHARE_CARD_SIZE, { width: 1200, height: 627 });
});

test('a page inherits the generic card: product name, never a page title', () => {
  const meta = suiteMetadata({ ...head, origin: 'https://library.example.test' });
  assert.equal(meta.openGraph.title, 'Vulpes Library');
  assert.equal(meta.twitter.title, 'Vulpes Library');
  assert.equal(meta.title.template, '%s · Vulpes Library');
  assert.equal(meta.metadataBase.href, 'https://library.example.test/');
  assert.equal(meta.openGraph.images[0].url, '/opengraph-image');
});

test('only a page that asks gets its own title in the card', () => {
  assert.equal(shareCard(head).openGraph.title, 'Vulpes Library');
  assert.equal(shareCard(head, { title: 'Handbook' }).openGraph.title, 'Handbook');
  assert.equal(shareCard(head, { title: 'Handbook' }).openGraph.siteName, 'Vulpes Library');
});

test('indexing and the icon set are each opted into', () => {
  const plain = suiteMetadata(head);
  assert.equal(plain.robots, undefined);
  assert.equal(plain.icons, undefined);
  const full = suiteMetadata({ ...head, indexed: false, iconSet: true });
  assert.deepEqual(full.robots, { index: false, follow: false });
  assert.equal(full.manifest, '/manifest.webmanifest');
  for (const { url } of full.icons.icon) assert.ok(isIconFile(url.replace('/icons/', '')), url);
});

test('the manifest lists only files the icon route serves, in a token colour', () => {
  const m = suiteManifest({ id: 'library', canon: 'v9', name: 'Vulpes Library', shortName: 'Vulpes', description: 'x' });
  for (const { src } of m.icons) assert.ok(Object.hasOwn(ICON_FILES, src.replace('/icons/', '')), src);
  assert.equal(m.theme_color, accentOf('library', 'v9').fill);
  assert.notEqual(accentOf('library', 'v9').fill, accentOf('library').fill);
});

test('a machine-family product has no den accent to wear', () => {
  assert.throws(() => accentOf('admin'));
});

test('every den head parses into a tile', () => {
  for (const file of ['den/corsac.svg', 'den/pampas.svg', 'den/fennec.svg', 'den/culpeo.svg', 'den/v9/vulpes.svg']) {
    const mark = markOf(readFileSync(join(root, 'assets', file), 'utf8'));
    assert.match(mark.viewBox, /^[\d.\s-]+$/, file);
    assert.ok(!mark.glyph.includes('<svg'), file);
    const tile = tileSvg(mark);
    assert.equal(tile.match(/<svg/g).length, 2, file);
    assert.ok(tile.includes('rx="112"'));
    assert.ok(!tileSvg(mark, { rounded: false }).includes('rx='));
  }
});
