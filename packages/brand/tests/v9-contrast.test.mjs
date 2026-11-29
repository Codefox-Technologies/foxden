// packages/brand/tests/v9-contrast.test.mjs
//
// The den canon v9's hard floor (guidelines/den-canon.md §11, "Gates"): AA text
// at 4.5:1 on every ground it sits on, and the marks' 3:1 (WCAG 1.4.11). Every
// pair is measured from the GENERATED files (dist/v9/*.css), so what is tested
// is what a product imports, not a copy of it. Each assertion names the spec's
// locked minimum in its message, so a token that moves says how far it fell.
//
// ΔE00 distances (§5.9) are information, never a gate (§2), so none is here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contrastRatio } from '../src/contrast.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
execFileSync('node', [join(root, 'scripts/build-css.mjs')]);

/** `--brand-v9-<name>: #hex` pairs of one generated file, without the prefix. */
const vars = (file) => Object.fromEntries(
  [...readFileSync(join(root, 'dist/v9', file), 'utf8').matchAll(/--brand-v9-([a-z0-9-]+):\s*(#[0-9a-f]{6});/g)]
    .map((m) => [m[1], m[2]]));

const IDS = ['fennec', 'corsac', 'pampas', 'recall', 'communications', 'cape', 'library'];
const core = vars('core.css');
const products = IDS.map((id) => ({ id, ...vars(`product-${id}.css`) }));
const white = core.paper;

// The rail's lockup is the shipped on-dark byline; its two inks are read out of
// the asset itself, so a recoloured byline is measured as it is drawn.
const bylineDark = readFileSync(join(root, 'assets/lockups/byline-dark.svg'), 'utf8');
const bylineInks = [...new Set([...bylineDark.matchAll(/fill="(#[0-9A-Fa-f]{6})"/g)].map((m) => m[1]))];
const WORDMARK_ON_DARK = '#F3EEE2'; // §3: the wordmark on dark, as shipped

const floor = (fg, bg, min, what) => {
  const r = contrastRatio(fg, bg);
  assert.ok(r >= min, `${what}: ${fg} on ${bg} is ${r.toFixed(2)}, under ${min}`);
};

test('every den product has a complete v9 set in the generated files', () => {
  const need = ['accent', 'fill', 'accent-ink', 'accent-soft', 'accent-soft-2', 'accent-line', 'accent-deep',
    'wash', 'panel', 'rail', 'rail-hover', 'rail-raise', 'rail-line', 'rail-ink', 'rail-ink-2', 'rail-mark',
    'ink', 'ink-2', 'muted', 'faint', 'line', 'line-soft', 'line-strong', 'hover', 'control-line',
    'grey-soft', 'grey-ink', 'grey-mark', 'series-1', 'series-5', 'sequential-1', 'sequential-5'];
  for (const p of products) for (const k of need) assert.ok(p[k], `${p.id} has no --brand-v9-${k}`);
  for (let i = 1; i <= 5; i++) assert.ok(products[0][`stage-${i}`], `fennec has no --brand-v9-stage-${i}`);
  assert.ok(bylineInks.length === 2, 'expected the byline\'s two inks ("by" and "Codefox")');
});

for (const p of products) {
  test(`${p.id}: ink on white, white on the fill, the fill as a letter on white`, () => {
    floor(p.ink, white, 4.5, 'ink on white (locked 17.42)');
    floor(core['on-fill'], p.fill, 4.5, 'white on the fill (locked 5.25, Cape)');
    floor(p.fill, white, 4.5, 'the fill as the active g key\'s letter on its white cap');
    floor(core['on-fill'], p.ink, 4.5, 'the "now" tag, white on ink (locked 17.42)');
  });

  test(`${p.id}: accent ink on white, the panel, the head wash and both selection washes`, () => {
    for (const g of [white, p.panel, p.wash, p['accent-soft'], p['accent-soft-2']])
      floor(p['accent-ink'], g, 4.5, 'accent ink (locked 4.62, Cape on the stronger wash)');
  });

  test(`${p.id}: the head band, the title in the deep, ink and muted on the wash`, () => {
    floor(p['accent-deep'], p.wash, 4.5, 'title on the wash (locked 12.66)');
    floor(p.ink, p.wash, 4.5, 'ink on the wash');
    floor(p.muted, p.wash, 4.5, 'muted on the wash (locked 6.71, Arctic)');
  });

  test(`${p.id}: rail ink and ink 2 on the rail, its hover and its raise`, () => {
    for (const g of [p.rail, p['rail-hover'], p['rail-raise']]) {
      floor(p['rail-ink'], g, 4.5, 'rail ink');
      floor(p['rail-ink-2'], g, 4.5, 'rail ink 2 (locked 6.45, Pampas on the raise)');
    }
  });

  test(`${p.id}: the byline and the wordmark on the rail`, () => {
    for (const ink of bylineInks) floor(ink, p.rail, 4.5, 'the byline (locked 4.89, Arctic\'s "Codefox")');
    floor(WORDMARK_ON_DARK, p.rail, 4.5, 'the wordmark on the rail');
  });

  test(`${p.id}: the side marker and the rail's focus ring hold 3:1 on every rail ground`, () => {
    for (const g of [p.rail, p['rail-hover'], p['rail-raise']])
      floor(p['rail-mark'], g, 3, 'the light tint (locked 6.35, Pampas on the raise)');
  });

  test(`${p.id}: ink and muted on the panel; faint on white only`, () => {
    floor(p.ink, p.panel, 4.5, 'ink on the panel');
    floor(p.muted, p.panel, 4.5, 'muted on the panel (locked 6.39)');
    floor(p.muted, white, 4.5, 'muted on white');
    floor(p.faint, white, 4.5, 'faint on white (locked 5.83)');
  });

  test(`${p.id}: the grey category, its text on its soft and white on its mark`, () => {
    floor(p['grey-ink'], p['grey-soft'], 4.5, 'grey category text');
    floor(core['on-fill'], p['grey-mark'], 4.5, 'white on the grey mark (locked 4.80, Arctic)');
  });

  test(`${p.id}: the accent edge and the control edge on white`, () => {
    floor(p['accent-line'], white, 3, 'accent edge (locked 3.06, Cape)');
    floor(p['control-line'], white, 3, 'control edge');
  });

  test(`${p.id}: the focus ring holds 3:1 on every ground a control sits on`, () => {
    for (const g of [white, p.panel, p.wash, p.hover, p['accent-soft'], p['accent-soft-2']])
      floor(p['accent-ink'], g, 3, 'the focus ring');
  });

  test(`${p.id}: gauge and clock lines on white and the panel`, () => {
    floor(core['gauge-line'], white, 3, 'gauge line on white');
    floor(core['gauge-line'], p.panel, 3, 'gauge line on the panel (locked 3.23, Culpeo)');
  });
}

test('fennec: the five stage marks hold 3:1 on their track (the panel)', () => {
  const f = products.find((p) => p.id === 'fennec');
  for (let i = 1; i <= 5; i++) floor(f[`stage-${i}`], f.panel, 3, `stage ${i} (locked 3.49, Qualified)`);
});

test('statuses: text on white and on its own soft; white on the success, danger and info solids', () => {
  for (const s of ['success', 'warning', 'danger', 'info']) {
    floor(core[`${s}-ink`], white, 4.5, `${s} text on white`);
    floor(core[`${s}-ink`], core[`${s}-soft`], 4.5, `${s} text on its soft (locked 4.72, success)`);
  }
  // The amber solid is a mark, never a fill under white text (§5.10), so it is held to 3:1 as a mark.
  for (const s of ['success', 'danger', 'info'])
    floor(core['on-fill'], core[`${s}-solid`], 4.5, `white on the ${s} solid (locked 4.53, info)`);
  floor(core['warning-solid'], white, 3, 'the amber mark on white');
});

test('red and gold: the ruby hairline, the urgent card edge, the row wash, the topaz edge and its wash', () => {
  floor(core['danger-solid'], white, 3, 'ruby hairline on white (locked 5.23)');
  floor(core['urgent-card-edge'], white, 3, 'urgent board-card edge (locked 3.56)');
  floor(core['danger-ink'], core['urgent-row-wash'], 4.5, 'danger text on the overdue row wash');
  floor(core['attention-edge'], white, 3, 'topaz edge on white');
  floor(core['attention-edge'], core['attention-wash'], 3, 'topaz edge on its wash (locked 3.04)');
  floor(core['warning-ink'], core['attention-wash'], 4.5, 'the amber figure on the attention wash');
});

test('people and tags: text on white and on its own soft, the mark on white', () => {
  const names = (prefix) => [...new Set(Object.keys(core)
    .filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length).split('-')[0]))];
  const people = names('person-');
  const tags = names('tag-');
  assert.deepEqual(people, ['azure', 'jade', 'rose', 'bronze', 'green']);
  assert.equal(tags.length, 8);
  for (const [prefix, list] of [['person-', people], ['tag-', tags]])
    for (const h of list) {
      floor(core[`${prefix}${h}-ink`], white, 4.5, `${prefix}${h} text on white`);
      floor(core[`${prefix}${h}-ink`], core[`${prefix}${h}-soft`], 4.5, `${prefix}${h} text on its soft (locked 5.01, green)`);
      floor(core[`${prefix}${h}-mark`], white, 3, `${prefix}${h} mark on white`);
    }
});

// Help's key caps (react/Help.tsx) are 11px text, so AA is 4.5:1. A cap has no colour of its own: ui.css' .fx-kbd
// draws its row's colour on a tint of that colour, faded by its opacity, and the kit draws it at full strength. Read
// from the stylesheets themselves, so a cap that goes back to muted text (4.27 to 1 in Library's Help, PR #2142) or
// to a fainter fade fails here. The popover is the v9 surface (white paper) at 92% over the white page: paper.
test('Help\'s key caps hold 4.5:1 at 11px, faded (the chassis alone) and at full strength (the kit)', () => {
  const css = (f) => readFileSync(join(root, 'css', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const block = (src, sel) => new RegExp(`(?:^|[}\\s])${sel.replace(/[.\-]/g, (c) => `\\${c}`)}\\s*\\{([^}]*)\\}`).exec(src)?.[1] ?? '';
  const kbd = block(css('ui.css'), '.fx-kbd');
  const tint = Number(/color-mix\(in srgb, currentColor (\d+)%, transparent\)/.exec(kbd)?.[1]) / 100;
  const faded = Number(/opacity:\s*([\d.]+)/.exec(kbd)?.[1]);
  const full = Number(/opacity:\s*([\d.]+)/.exec(block(css('kit/forms.css'), '.fx-kbd'))?.[1]);
  const role = /color:\s*var\((--fx-[a-z0-9-]+)/.exec(block(css('kit/instruments.css'), '.fx-help-keys dd'))?.[1];
  const token = new RegExp(`${role}:\\s*var\\(--brand-v9-([a-z0-9-]+)\\)`).exec(css('den-v9.css'))?.[1];
  assert.ok(tint > 0 && faded > 0 && full > 0 && token, `could not read the cap: tint ${tint}, opacity ${faded} and ${full}, role ${role} (${token})`);
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const mix = (fg, bg, a) => `#${rgb(fg).map((c, i) => Math.round(c * a + rgb(bg)[i] * (1 - a)).toString(16).padStart(2, '0')).join('')}`;
  for (const p of products) {
    const ground = mix(p[token], white, tint);
    for (const opacity of [faded, full])
      floor(mix(p[token], ground, opacity), ground, 4.5, `${p.id}: Help's cap in ${token} at ${opacity} on its ${tint * 100}% tint`);
  }
});
