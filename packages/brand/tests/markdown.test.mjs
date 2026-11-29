// packages/brand/tests/markdown.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { linkAttrs, showsImage } from '../react/markdown.ts';

/**
 * react/Markdown.tsx is rendered for real by the products that consume it
 * (Culpeo's tests/markdown.test.ts); this package has no React installed, so
 * here are its decisions (markdown.ts) and the properties of its source that a
 * product's own override must not be able to undo.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// The code only: the doc comment names what is deliberately absent.
const tsx = readFileSync(join(root, 'react/Markdown.tsx'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const css = readFileSync(join(root, 'css/ui.css'), 'utf8');

test('linkAttrs: a link with a scheme leaves the app without a referrer', () => {
  for (const href of ['https://example.com', 'HTTP://x.test', 'mailto:a@b.test', 'tel:+441234', '//other.test/x']) {
    assert.deepEqual(linkAttrs(href), { target: '_blank', rel: 'noopener noreferrer nofollow' }, href);
  }
});

test('linkAttrs: a path, query or fragment stays in the app', () => {
  for (const href of ['/items/42', 'items/42', '?tab=plan', '#done', '', undefined]) {
    assert.deepEqual(linkAttrs(href), {}, String(href));
  }
});

test('showsImage: all, none, or what the gate admits; never an empty src', () => {
  assert.equal(showsImage('https://x.test/a.png', true), true);
  assert.equal(showsImage('https://x.test/a.png', false), false);
  const ours = (src) => src.startsWith('/api/attachments/');
  assert.equal(showsImage('/api/attachments/1', ours), true);
  assert.equal(showsImage('https://tracker.test/pixel.gif', ours), false);
  assert.equal(showsImage('', true), false);
  assert.equal(showsImage(undefined, true), false);
});

test('Markdown.tsx renders no raw HTML and keeps the default URL transform', () => {
  assert.doesNotMatch(tsx, /rehype-raw|rehypeRaw|skipHtml|urlTransform=|allowedElements/);
  assert.match(tsx, /remarkPlugins=\{\[gfm, \.\.\.remarkPlugins\]\}/, 'GFM runs first, before any product plugin');
});

test('Markdown.tsx imports no renderer: most products typecheck it and have none', () => {
  const imports = [...tsx.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(imports.filter((i) => !i.startsWith('./') && i !== 'react'), []);
});

test('a product cannot replace the suite link or image', () => {
  assert.match(tsx, /components\?: Omit<C, "a" \| "img">/);
  // The suite's a and img are spread last, so they win at runtime too.
  assert.match(tsx, /\{ \.\.\.components, \.\.\.suite \}/);
});

test('Markdown.tsx names no colour, and its one class is defined in ui.css', () => {
  assert.doesNotMatch(tsx, /#[0-9a-f]{3,8}\b/i);
  const used = new Set([...tsx.matchAll(/"(fx-[a-z0-9-]+)"/g)].map((m) => m[1]));
  assert.deepEqual([...used], ['fx-markdown']);
  assert.match(css, /\.fx-markdown pre \{\s*overflow-x: auto;/);
});
