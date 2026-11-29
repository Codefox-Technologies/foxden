// packages/brand/tests/chassis.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contrastRatio } from '../src/contrast.mjs';

/**
 * The den chassis (css/den.css, css/den-dark.css, css/ui.css) is the layer
 * two products now share instead of each re-deriving it. These tests are what
 * make sharing safe: the chassis may hold a literal hex only where that hex
 * is a brand token or a derivation declared here, and the control layer may
 * hold none at all.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const core = JSON.parse(readFileSync(join(root, 'tokens/core.json'), 'utf8'));
const products = JSON.parse(readFileSync(join(root, 'tokens/products.json'), 'utf8'));
const den = core.families.den;
const read = (f) => readFileSync(join(root, 'css', f), 'utf8');
// Comments are stripped first: both files discuss the drifted values they
// replaced (`#faf7f0`, the UA placeholder grey), and prose about a colour is
// not a use of it.
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const hexes = (css) => [...strip(css).matchAll(/#[0-9a-fA-F]{6}\b/g)].map((m) => m[0].toLowerCase());

/** Brand tokens, plus the derivations the chassis is allowed to name. Each
 *  derivation earns its place by being a step BETWEEN two tokens that no
 *  token names — never a new colour. */
const TOKENS = new Set([
  den.groundLight, den.groundDark, den.surfaceLight, den.surfaceDark,
  den.inkLight, den.inkDark, den.borderLight, den.borderDark,
  core.semantic.success, core.semantic.danger, core.semantic.warning,
  // The machine accent earns its place here with bug-report.css, which is the
  // one chassis file that renders inside machine-family products too — Admin
  // has no --fx-accent for its `var()` to resolve, so the fallback has to be
  // the accent that product actually wears.
  core.families.machine.accent,
].map((h) => h.toLowerCase()));

const DERIVED = {
  '#f0ede8': 'surface-2: one step off the light ground',
  '#ede9e1': 'line-soft: a divider inside a surface, light',
  '#d8d2c6': 'line-strong: the line under a control, light',
  '#5e584f': 'muted: secondary reading text (floor 6.03:1)',
  '#777068': 'muted-soft: placeholder/metadata (4.88:1 on white)',
  '#fdf5f4': 'danger-soft: the danger hover ground, light',
  '#26221a': 'surface-2 on ink',
  '#262019': 'line-soft on ink',
  '#3a342c': 'line-strong on ink',
  '#b9b09c': 'muted on ink (floor 6.71:1)',
  '#948b78': 'muted-soft on ink',
  '#e07a6a': 'danger lifted for the ink canvas',
  '#2a1d1a': 'danger-soft on ink',
  '#5cb79f': 'success lifted for the ink canvas',
  '#c8ad3f': 'warning lifted for the ink canvas',
};

test('the chassis names only brand tokens and declared derivations', () => {
  // bug-report.css is here rather than in the zero-hex list below because it
  // is the one file that must render with NO chassis on the page: every colour
  // is `var(--fx-*, <token>)`, and the token half is the literal. Same rule
  // though — a hex that is not a brand token or a declared derivation fails.
  for (const file of ['den.css', 'den-dark.css', 'bug-report.css'])
    for (const hex of hexes(read(file)))
      assert.ok(TOKENS.has(hex) || hex in DERIVED,
        `${file} carries ${hex}, which is neither a brand token nor a declared derivation`);
});

test('every declared derivation is actually used', () => {
  const css = read('den.css') + read('den-dark.css');
  for (const hex of Object.keys(DERIVED))
    assert.ok(css.toLowerCase().includes(hex), `${hex} is declared but no longer used — drop it`);
});

test('the control and shell layers carry no colour of their own', () => {
  for (const file of ['ui.css', 'shell.css', 'palette.css'])
    assert.deepEqual(hexes(read(file)), [],
      `css/${file} must express every colour as a chassis var — a rule needing a hex belongs in den.css`);
});

test('reading greys clear 4.5:1 on every surface they can land on', () => {
  const light = ['#faf8f5', '#ffffff', '#f0ede8'];
  const ink = ['#15130e', '#1e1b14', '#26221a'];
  for (const g of light)
    assert.ok(contrastRatio('#5e584f', g) >= 4.5, `light --fx-muted fails on ${g}`);
  for (const g of ink)
    assert.ok(contrastRatio('#b9b09c', g) >= 4.5, `ink --fx-muted fails on ${g}`);
});

test('every accent fill holds white text at 4.5:1', () => {
  for (const p of products.filter((p) => p.accent))
    assert.ok(contrastRatio('#FFFFFF', p.accent.fill) >= 4.5,
      `${p.id} accent.fill ${p.accent.fill} cannot carry white (white on the fill, always)`);
});

test('the focus ring (accent-ink) clears 3:1 on every light surface', () => {
  for (const p of products.filter((p) => p.accent))
    for (const g of ['#faf8f5', '#ffffff', '#f0ede8'])
      assert.ok(contrastRatio(p.accent.ink, g) >= 3,
        `${p.id} focus ring ${p.accent.ink} fails WCAG 1.4.11 on ${g}`);
});

test('the warning hue clears 4.5:1 as text on every surface, in both themes', () => {
  for (const g of ['#faf8f5', '#ffffff', '#f0ede8'])
    assert.ok(contrastRatio(core.semantic.warning, g) >= 4.5, `--fx-warn fails on ${g}`);
  for (const g of ['#15130e', '#1e1b14', '#26221a'])
    assert.ok(contrastRatio('#c8ad3f', g) >= 4.5, `ink --fx-warn fails on ${g}`);
});
