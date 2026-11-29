import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { markInTree } from './in-tree.mjs';

// Transpile in this process, as frame.test.mjs does: the sandbox cannot launch Vite's compiler child.
const require = createRequire(new URL('../../../tools/den-showroom/package.json', import.meta.url));
const ts = require('typescript');
const { createElement: h } = require('react');
const { renderToStaticMarkup: render } = require('react-dom/server');
const reactPaths = Object.fromEntries(['react', 'react/jsx-runtime', 'react/jsx-dev-runtime'].map(name => [name, new URL(`file://${require.resolve(name)}`).href]));
const base = new URL('../react/', import.meta.url);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (reactPaths[specifier]) return { url: reactPaths[specifier], shortCircuit: true };
    if (specifier === 'next/link') return { url: new URL('../../../tools/den-showroom/src/stubs/next-link.tsx', import.meta.url).href, shortCircuit: true };
    if (specifier.startsWith('.') && context.parentURL) {
      const url = new URL(specifier, context.parentURL);
      for (const ext of ['.ts', '.tsx']) if (existsSync(fileURLToPath(url) + ext)) return { url: url.href + ext, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (/\.tsx?$/.test(url)) return { format: 'module', source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText, shortCircuit: true };
    return next(url, context);
  },
});
const state = await import(new URL('update-state.ts', base));
const updates = await import(new URL('Updates.tsx', base));
const marks = await import(new URL('product-marks.ts', base));
hooks.deregister();

const stamp = { version: 'a'.repeat(40), build: 139, builtAt: '2026-11-05T11:45:00', release: '0.2.0.139' };

test('the banner records a first visit, shows once per new build, and is quiet otherwise', () => {
  assert.equal(state.bannerStep(null, stamp.version), 'record');
  assert.equal(state.bannerStep('b'.repeat(40), stamp.version), 'show');
  assert.equal(state.bannerStep(stamp.version, stamp.version), 'none');
  assert.equal(state.bannerStep(null, null), 'none');
  assert.equal(state.bannerStep('x', undefined), 'none');
});

test('the remembered-build key is the one Arctic always used', () => {
  assert.equal(state.seenKey('arctic'), 'arctic-seen-version');
});

test('the sentence is the suite\'s one wording', () => {
  assert.match(state.updatedSentence(stamp, new Date('2026-11-05T15:00:00')), /^Updated to version 0\.2\.0\.139, released today at 11:45/);
  assert.equal(state.updatedSentence({ version: null, build: null, builtAt: null, release: null }), null);
});

test('a health body is read for its stamp, and a body with no version is no build', () => {
  assert.deepEqual(state.stampFromHealth({ ok: true, version: 'abc', build: 3, release: '1.0.0.3', builtAt: 't' }), { version: 'abc', build: 3, release: '1.0.0.3', builtAt: 't' });
  assert.deepEqual(state.stampFromHealth({ version: 'abc' }), { version: 'abc', build: null, release: null, builtAt: null });
  assert.equal(state.stampFromHealth({ ok: false, version: null }), null);
  assert.equal(state.stampFromHealth(null), null);
});

test('a product wears its own logo mark, served from its own /brand, and the fox when it has none', () => {
  assert.equal(marks.productMarkSrc('recall'), '/brand/arctic.svg');
  assert.equal(marks.productMarkSrc('communications'), '/brand/culpeo.svg');
  assert.equal(marks.productMarkSrc('management'), '/brand/admin.svg');
  assert.equal(marks.productMarkSrc('library'), null);
  assert.equal(marks.productMarkSrc('cloud'), null);
  assert.equal(marks.productMarkSrc('constructor'), null);
  assert.match(render(h(updates.UpdateMark, { app: 'fennec' })), /<img class="fx-update-mark" src="\/brand\/fennec\.svg"/);
  assert.match(render(h(updates.UpdateMark, { app: 'library' })), /fx-update-mark-fox/);
  assert.doesNotMatch(render(h(updates.UpdateMark, { app: 'library' })), /<span class="fx-update-mark"[^>]*>[A-Za-z]{2}</);
});

test('every mark in the lookup is a real asset in the brand package', async () => {
  const { existsSync } = await import('node:fs');
  for (const file of Object.values(marks.PRODUCT_MARKS).filter((file) => markInTree(`machine/${file}`))) {
    const found = ['den', 'machine'].some((dir) => existsSync(new URL(`../assets/${dir}/${file}`, import.meta.url)));
    assert.ok(found, `${file} is in neither assets/den nor assets/machine`);
  }
});

test('the banner renders nothing on the server: it speaks only after it has read the health body', () => {
  assert.equal(render(h(updates.UpdateBanner, { product: 'arctic', app: 'recall' })), '');
});

test('updates.css wears the chassis and nothing else: no hand-typed colour, light or dark', () => {
  const css = readFileSync(new URL('../css/updates.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|\boklch\(/);
  assert.match(css, /var\(--fx-ink\)/);
});
