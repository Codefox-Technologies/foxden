// packages/brand/tests/contrast.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contrastRatio } from '../src/contrast.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const core = JSON.parse(readFileSync(join(root, 'tokens/core.json'), 'utf8'));
const products = JSON.parse(readFileSync(join(root, 'tokens/products.json'), 'utf8'));
const den = core.families.den;

test('sanity: black on white is 21', () => {
  assert.ok(Math.abs(contrastRatio('#000000', '#FFFFFF') - 21) < 0.01);
});

test('den ink meets 4.5:1 on both grounds', () => {
  assert.ok(contrastRatio(den.inkLight, den.groundLight) >= 4.5);
  assert.ok(contrastRatio(den.inkDark, den.groundDark) >= 4.5);
});

test('den accent-ink variants meet 4.5:1 on the light ground (text roles)', () => {
  for (const p of products.filter(p => p.accent))
    assert.ok(contrastRatio(p.accent.ink, den.groundLight) >= 4.5,
      `${p.id} accent.ink ${p.accent.ink} fails on ${den.groundLight}`);
});

test('den accents meet 3:1 on their grounds (large/graphic roles)', () => {
  for (const p of products.filter(p => p.accent)) {
    assert.ok(contrastRatio(p.accent.light, den.groundLight) >= 3,
      `${p.id} light accent fails`);
    assert.ok(contrastRatio(p.accent.dark, den.groundDark) >= 3,
      `${p.id} dark accent fails`);
  }
});

test('machine accent meets 3:1 on ink and tile', () => {
  const m = core.families.machine;
  assert.ok(contrastRatio(m.accent, m.ink) >= 3);
  assert.ok(contrastRatio(m.accent, m.tile) >= 3);
});

test('machine accent-ink meets 4.5:1 on light grounds (orange TEXT role)', () => {
  const m = core.families.machine;
  assert.ok(contrastRatio(m.accentInk, den.groundLight) >= 4.5);
  assert.ok(contrastRatio(m.accentInk, den.surfaceLight) >= 4.5);
});

// Fennec's own theme (Dorian): cool neutrals, the indigo accent,
// status colours, categorical tags and chart steps, each mode measured on the
// grounds it is drawn on. products/crm/src/app/globals.css maps them.
const fennec = products.find(p => p.id === 'fennec');
for (const [mode, t] of Object.entries(fennec.theme)) {
  const grounds = [t.ground, t.surface, t.surface2];
  const text = mode === 'light' ? fennec.accent.ink : fennec.accent.dark;

  test(`fennec ${mode}: ink, both greys and the accent text read at 4.5:1 on every ground`, () => {
    for (const g of grounds)
      for (const [name, c] of [['ink', t.ink], ['muted', t.muted], ['mutedSoft', t.mutedSoft], ['accent text', text]])
        assert.ok(contrastRatio(c, g) >= 4.5, `${name} ${c} on ${g}: ${contrastRatio(c, g).toFixed(2)}`);
  });

  test(`fennec ${mode}: status text reads at 4.5:1 on every ground and on its own soft ground`, () => {
    for (const s of ['success', 'warning', 'danger', 'info'])
      for (const g of [...grounds, t[`${s}Soft`]])
        assert.ok(contrastRatio(t[s], g) >= 4.5, `${s} ${t[s]} on ${g}: ${contrastRatio(t[s], g).toFixed(2)}`);
    assert.ok(contrastRatio('#FFFFFF', t.dangerFill) >= 4.5, `white on dangerFill ${t.dangerFill}`);
  });

  test(`fennec ${mode}: every tag's ink reads at 4.5:1 on its own ground`, () => {
    for (const [hue, { bg, ink }] of Object.entries(t.tag))
      assert.ok(contrastRatio(ink, bg) >= 4.5, `${hue} tag ${ink} on ${bg}: ${contrastRatio(ink, bg).toFixed(2)}`);
  });

  test(`fennec ${mode}: chart marks and the good/bad marks clear 3:1 on the card`, () => {
    // vizWarn is left out on purpose: a warning mark always carries its label
    // and icon (the dataviz status rule), and amber cannot clear 3:1 on white.
    for (const c of [...t.chart, t.vizGood, t.vizBad])
      assert.ok(contrastRatio(c, t.surface) >= 3, `${c} on ${t.surface}: ${contrastRatio(c, t.surface).toFixed(2)}`);
  });

  test(`fennec ${mode}: the focus ring clears 3:1 on every ground`, () => {
    for (const g of grounds) assert.ok(contrastRatio(text, g) >= 3, `focus ${text} on ${g}`);
  });
}

test('one copy for the suite: the 0.03928 decode equals sRGB 0.04045 on every 8-bit channel, so a product moving here changes no ratio', async () => {
  const { relativeLuminance } = await import('../src/contrast.mjs');
  const srgb = (c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  for (let c = 0; c < 256; c++) {
    const hex = `#${c.toString(16).padStart(2, '0').repeat(3)}`;
    const expected = 0.2126 * srgb(c) + 0.7152 * srgb(c) + 0.0722 * srgb(c);
    assert.equal(relativeLuminance(hex), expected, hex);
  }
  assert.equal(relativeLuminance('#ffffff'), 1);
  assert.equal(relativeLuminance('#000000'), 0);
});
