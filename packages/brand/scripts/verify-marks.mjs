// packages/brand/scripts/verify-marks.mjs
// Renders each mark SVG with Chromium and prints where to compare it against its comp.
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.FOX_BROWSER
  || `${process.env.HOME}/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome`;
const targets = [
  // [name, production svg, comp to eyeball against]
  ['pulse', 'assets/machine/pulse.svg', 'assets/machine/pulse-comp.png'],
  ['probe', 'assets/machine/probe.svg', 'assets/machine/probe-comp.png'],
  ['fox-admin', 'assets/machine/fox-admin.svg', 'assets/machine/admin-comp.png'],
  ['fox', 'assets/codefox/fox.svg', 'assets/codefox/fox-source.png'],
  // The den canon v9 heads (assets/den/v9/), repainted in tints of each accent: the
  // shape is the shipped head's, so each is eyeballed against it. Vulpes is new, against its comp.
  ...['fennec', 'corsac', 'pampas', 'arctic', 'culpeo', 'cape'].map((n) =>
    [`v9-${n}`, `assets/den/v9/${n}.svg`, `assets/den/${n}.svg`]),
  ['v9-vulpes', 'assets/den/v9/vulpes.svg', 'the "reader" comp'],
];
for (const [name, rel, comp] of targets) {
  const svg = join(root, rel);
  const out = `/tmp/brand-verify-${name}.png`;
  execFileSync(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu',
    `--screenshot=${out}`, '--window-size=512,512', `file://${svg}`]);
  console.log(`${name}: rendered ${out} - compare against ${comp}`);
}
