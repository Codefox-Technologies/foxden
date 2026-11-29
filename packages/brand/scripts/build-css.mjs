// packages/brand/scripts/build-css.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const core = JSON.parse(readFileSync(join(root, 'tokens/core.json'), 'utf8'));
const products = JSON.parse(readFileSync(join(root, 'tokens/products.json'), 'utf8'));
const kebab = s => s.replace(/([A-Z])/g, '-$1').toLowerCase();
const HEADER = `/* GENERATED FILE - edit tokens/, then npm run build. Source: @codefox/brand */\n`;

let css = HEADER + ':root {\n';
for (const [fam, vals] of Object.entries(core.families))
  for (const [k, v] of Object.entries(vals))
    css += `  --brand-${fam}-${kebab(k)}: ${v};\n`;
for (const [k, v] of Object.entries(core.semantic))
  css += `  --brand-${kebab(k)}: ${v};\n`;
for (const [k, v] of Object.entries(core.type))
  css += `  --brand-font-${kebab(k)}: "${v}";\n`;
css += '}\n';
mkdirSync(join(root, 'dist'), { recursive: true });
writeFileSync(join(root, 'dist/core.css'), css);

// --brand-accent-fill is what a primary button is filled with under white
// text (DESIGN.md, founder ruling). It is the light accent for a
// product whose accent holds white at AA, and a gated darker cut of it for
// one whose does not — Corsac (3.32:1; Fennec's sand was the other, 3.19:1,
// until its indigo, which holds white at 6.00:1). Emitted per
// product rather than derived in CSS because "which cut" is a ruling, not a
// formula; tests/contrast.test.mjs re-measures every one of them.
//
// A product with a `theme` (Fennec only, Dorian's palette) also
// gets its own neutrals, status colours, categorical tags and chart steps, as
// `--brand-<id>-<key>-<light|dark>` (nested keys and array indexes joined by
// dashes: `--brand-fennec-tag-blue-bg-light`, `--brand-fennec-chart-1-dark`).
// The product maps them onto the chassis roles in its own stylesheet; no
// other product's overlay changes.
const themeVars = (id, theme) => {
  let out = '';
  const walk = (path, v, mode) => {
    if (typeof v === 'string') out += `  --brand-${id}-${path.join('-')}-${mode}: ${v};\n`;
    else if (Array.isArray(v)) v.forEach((x, i) => walk([...path, String(i + 1)], x, mode));
    else for (const [k, x] of Object.entries(v)) walk([...path, kebab(k)], x, mode);
  };
  for (const [mode, values] of Object.entries(theme)) walk([], values, mode);
  return out;
};
for (const p of products.filter(p => p.accent)) {
  writeFileSync(join(root, `dist/product-${p.id}.css`),
    HEADER + `:root {\n  --brand-accent: ${p.accent.light};\n  --brand-accent-dark: ${p.accent.dark};\n  --brand-accent-ink: ${p.accent.ink};\n  --brand-accent-fill: ${p.accent.fill};\n${p.theme ? themeVars(p.id, p.theme) : ''}}\n`);
}

// The den canon v9 (locked), opt-in and
// apart: everything above is written exactly as before, and the v9 values go
// to dist/v9/ as --brand-v9-* custom properties, which nothing reads until a
// product imports css/den-v9.css and sets data-den="v9" on <html>.
//
// Names are the token keys in kebab case, digits split off too
// (`accentSoft2` is `--brand-v9-accent-soft-2`, `railInk2` is
// `--brand-v9-rail-ink-2`), nested keys and 1-based array indexes joined by
// dashes (`--brand-v9-person-azure-ink`, `--brand-v9-series-1`).
//
// A product's file answers to `:root` (a product imports its own file only)
// and to `[data-product="<id>"]`, so a page that loads all seven (the
// showroom) wears whichever one the element names; `:root[data-product]`
// outranks the other files' bare `:root` whatever order they load in.
const v9Kebab = s => s.replace(/([A-Z])/g, '-$1').replace(/(\d+)/g, '-$1').toLowerCase();
const v9Vars = (value) => {
  let out = '';
  const walk = (path, v) => {
    if (typeof v === 'string') out += `  --brand-v9-${path.join('-')}: ${v};\n`;
    else if (Array.isArray(v)) v.forEach((x, i) => walk([...path, String(i + 1)], x));
    else for (const [k, x] of Object.entries(v)) walk([...path, v9Kebab(k)], x);
  };
  walk([], value);
  return out;
};
const V9_HEADER = `/* GENERATED FILE - edit tokens/ (the "v9" keys), then npm run build. Source: @codefox/brand.\n   Den canon v9; opt-in: read only under :root[data-den="v9"] (css/den-v9.css). */\n`;
mkdirSync(join(root, 'dist/v9'), { recursive: true });
writeFileSync(join(root, 'dist/v9/core.css'), V9_HEADER + ':root {\n' + v9Vars(core.v9) + '}\n');
for (const p of products.filter(p => p.v9)) {
  writeFileSync(join(root, `dist/v9/product-${p.id}.css`),
    V9_HEADER + `:root, :root[data-product="${p.id}"], [data-product="${p.id}"] {\n` + v9Vars(p.v9) + '}\n');
}
console.log('dist/ CSS written');
