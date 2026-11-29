/** axe on every Library page and every acceptance screen, served from dist.
 * Build first, then:
 *   PLAYWRIGHT_MODULE=/abs/playwright/index.mjs CHROMIUM_EXECUTABLE=/abs/chrome AXE_CORE=/abs/axe.min.js node scripts/axe-check.mjs
 * PRODUCTS=pampas narrows the products (default all seven, since contrast follows the accent);
 * AXE_REPORT=/path.json writes every finding. Exit 1 on any WCAG 2.2 A or AA violation;
 * best-practice findings are listed and never fail.
 */
import { createServer } from 'node:http';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { axe } from './axe.mjs';

const root = fileURLToPath(new URL('../dist/', import.meta.url));
const pages = await readFile(new URL('../src/pages/pages-list.ts', import.meta.url), 'utf8');
const screens = await readFile(new URL('../src/acceptance/screens.ts', import.meta.url), 'utf8');
const library = [...pages.matchAll(/href: "([^"]+)"[^\n]+group: "Library"/g)].map(match => match[1]);
const acceptance = [...screens.matchAll(/slug: '([^']+)', product: '([^']+)'/g)].map(([, slug, product]) => ({ route: `/acceptance/${slug}`, product }));
const products = (process.env.PRODUCTS ?? 'fennec,corsac,pampas,recall,communications,cape,library').split(',');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.json': 'application/json' };
const server = createServer(async (request, response) => {
  try {
    const path = decodeURIComponent(new URL(request.url, 'http://showroom').pathname);
    const file = resolve(root, '.' + (path === '/' ? '/index.html' : path));
    if (!file.startsWith(root.endsWith(sep) ? root : root + sep) || !(await stat(file)).isFile()) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream' });
    response.end(await readFile(file));
  } catch { response.writeHead(404).end(); }
});

// The specimens on a Library page draw forced states and deliberate "Don't" examples; both are judged by eye, not by axe,
// and a forced state's inert stage is not reachable. They are left out, and everything else on the page is checked.
const EXCLUDE = ['.sr-do-dont > .sr-specimen:last-child', '.sr-stage', '.sr-thumbnail'];

let browser;
const findings = new Map();
let checked = 0;
try {
  await new Promise((ready, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', ready); });
  const module = process.env.PLAYWRIGHT_MODULE;
  if (!module) throw new Error('Set PLAYWRIGHT_MODULE to the installed Playwright index.mjs.');
  const { chromium } = await import(pathToFileURL(resolve(module)).href);
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } });
  const targets = [
    ...products.flatMap(product => library.map(route => ({ route, product }))),
    ...acceptance.filter(screen => products.includes(screen.product)),
  ];
  for (const { route, product } of targets) {
    await page.goto(`http://127.0.0.1:${server.address().port}/?product=${product}&v9=on#${route}`, { waitUntil: 'networkidle' });
    await page.locator('main h1').first().waitFor();
    await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
    const { violations, advice } = await axe(page, { exclude: EXCLUDE });
    checked++;
    for (const item of [...violations, ...advice]) {
      const key = `${item.wcag ? 'WCAG' : 'advice'} ${item.id}`;
      const entry = findings.get(key) ?? { ...item, pages: new Set(), nodes: 0, examples: new Set() };
      entry.pages.add(`${product} ${route}`);
      entry.nodes += item.targets.length;
      for (const target of item.targets.slice(0, 2)) if (entry.examples.size < 6) entry.examples.add(`${route}: ${target}`);
      findings.set(key, entry);
    }
    if (violations.length) console.log(`FAIL ${product} ${route}: ${violations.map(item => `${item.id} x${item.targets.length}`).join(', ')}`);
  }
  const sorted = [...findings.entries()].sort(([a], [b]) => a.localeCompare(b));
  for (const [key, entry] of sorted) {
    console.log(`\n${key} (${entry.impact}): ${entry.help}\n  ${entry.nodes} nodes on ${entry.pages.size} pages\n  ${[...entry.examples].join('\n  ')}`);
  }
  if (process.env.AXE_REPORT) await writeFile(process.env.AXE_REPORT, JSON.stringify(sorted.map(([key, entry]) => ({ key, ...entry, pages: [...entry.pages], examples: [...entry.examples] })), null, 2));
  const wcag = sorted.filter(([key]) => key.startsWith('WCAG'));
  console.log(`\naxe: ${checked} pages checked, ${wcag.length} WCAG rules violated, ${sorted.length - wcag.length} best-practice findings`);
  process.exitCode = wcag.length ? 1 : 0;
} catch (error) {
  console.error(`axe check could not finish: ${error.message}`);
  process.exitCode = 2;
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
