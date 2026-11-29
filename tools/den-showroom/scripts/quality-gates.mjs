/** The gate kit (packages/brand/testing) run against the showroom's acceptance screens and its
 * Quality page, as a product runs it in its own e2e: which gates pass, which fail, and why.
 * Build first, then run with Playwright installed (or PLAYWRIGHT_MODULE=/absolute/index.mjs);
 * CHROMIUM_EXECUTABLE optionally selects an installed browser. No web server is needed:
 * Playwright fulfils requests from dist/, as behaviour-interactions.mjs does.
 *
 *   node scripts/quality-gates.mjs            exit 1 when any gate fails
 */
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as kit from '../../../packages/brand/testing/index.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const origin = 'http://den-kit.test';
const screens = [...readFileSync(new URL('../src/acceptance/screens.ts', import.meta.url), 'utf8').matchAll(/slug: '([^']+)', product: '([^']+)'/g)].map(([, slug, product]) => ({ slug, product, route: `${origin}/#/acceptance/${slug}` }));

// The clients Vulpes' rail leaves out, from the same lists the acceptance shell caps (src/acceptance/shell.tsx).
const shell = readFileSync(new URL('../src/acceptance/shell.tsx', import.meta.url), 'utf8');
const list = (name) => JSON.parse(shell.match(new RegExp(`const ${name} = (\\[[^\\]]*\\])`))[1].replace(/'/g, '"'));
const shown = new Set([...list('VULPES_PINNED'), ...list('VULPES_RECENT')].slice(0, 6));
const hidden = list('VULPES_CLIENTS').filter((name) => !shown.has(name));

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
await context.route(`${origin}/**`, async (route) => {
  const pathname = new URL(route.request().url()).pathname;
  const file = resolve(dist, `.${pathname === '/' ? '/index.html' : pathname}`);
  const contentType = ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png' })[extname(file)] || 'application/octet-stream';
  if (!file.startsWith(`${resolve(dist)}/`)) return route.fulfill({ status: 403, body: 'Outside the build' });
  try { await route.fulfill({ body: await readFile(file), contentType }); } catch { await route.fulfill({ status: 404, body: 'Missing build asset' }); }
});
const page = await context.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));

const results = [];
async function run(gate, where, check) {
  const started = Date.now();
  try {
    const { checked } = await check();
    results.push({ gate, where, ok: true, checked, ms: Date.now() - started });
  } catch (error) {
    results.push({ gate, where, ok: false, problems: error.problems ?? [String(error.stack ?? error)], ms: Date.now() - started });
  }
}

const routes = screens.map((screen) => screen.route);
const quality = [`${origin}/#/quality`];
try {
  // Arctic's meeting screens draw the record beside its list: a frame of their own.
  const listAndDetail = routes.filter((route) => /arctic-meeting-/.test(route));
  await run('G5 one frame', 'the 16 acceptance screens', () => kit.frame(page, { routes: { 'single pane': routes.filter((route) => !listAndDetail.includes(route)), 'list beside a record': listAndDetail } }));
  for (const product of [...new Set(screens.map((screen) => screen.product))]) {
    await run('G4 plain words', `${product}'s acceptance screens`, () => kit.plainWords(page, { routes: screens.filter((s) => s.product === product).map((s) => s.route), product }));
  }
  await run('G3 Help says what it shows', 'the 16 acceptance screens', () => kit.helpSaysWhatItShows(page, { routes }));
  await run('G8 figures lead somewhere', 'the 16 acceptance screens', () => kit.figuresLeadSomewhere(page, { routes }));
  await run('G9 everything within reach', `Vulpes Sales space, the ${hidden.length} clients its rail leaves out`, () => kit.everythingWithinReach(page, { route: `${origin}/#/acceptance/library-documents`, names: hidden }));
  await run('G9 everything within reach', 'every rail row on Corsac documents', () => kit.everythingWithinReach(page, { route: `${origin}/#/acceptance/corsac-documents` }));
  await run('G1 undo or name it', 'the 16 acceptance screens', () => kit.undoOrNameIt(page, { routes }));
  await run('G6 warn before it leaves', 'the 16 acceptance screens', () => kit.warnBeforeItLeaves(page, { routes }));
  await run('G7 a failure says what to do', 'the 16 acceptance screens', () => kit.failureSaysWhatToDo(page, { routes }));
  // The Quality page draws each pattern a gate checks, so the kit should pass there.
  await run('G1 undo or name it', 'the Quality page', () => kit.undoOrNameIt(page, { routes: quality, controls: [
    { route: quality[0], control: 'button:has-text("Remove Mutual NDA, Lumenworks")' },
    { route: quality[0], control: 'button:text-is("Void document")', object: 'Mutual NDA, Lumenworks' },
  ] }));
  await run('G6 warn before it leaves', 'the Quality page', () => kit.warnBeforeItLeaves(page, { routes: quality, controls: [{ route: quality[0], control: 'button:text-is("Share Pricing v2")', audience: 'Acme Logistics' }] }));
  await run('G7 a failure says what to do', 'the Quality page', () => kit.failureSaysWhatToDo(page, { routes: quality }));
  await run('G8 figures lead somewhere', 'the Quality page', () => kit.figuresLeadSomewhere(page, { routes: quality }));
  await run('G4 plain words', 'the Groups of things and Background work pages', () => kit.plainWords(page, { routes: [`${origin}/#/things-kit`, `${origin}/#/work-kit`] }));
} finally {
  await browser.close();
}

for (const result of results) {
  console.log(`${result.ok ? 'pass' : 'FAIL'}  ${result.gate}, ${result.where}${result.ok ? ` (${result.checked} checked)` : ''}`);
  if (!result.ok) for (const problem of result.problems) console.log(`        ${problem}`);
}
if (errors.length) console.log(`page errors: ${[...new Set(errors)].join('; ')}`);
const failed = results.filter((result) => !result.ok).length;
console.log(`${results.length - failed} of ${results.length} gate runs pass`);
process.exitCode = failed ? 1 : 0;
