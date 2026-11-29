/** Capture the lab on the left and its library rebuild on the right.
 * PLAYWRIGHT_MODULE and CHROMIUM_EXECUTABLE match overflow-check.mjs.
 * node scripts/acceptance-shots.mjs /tmp/den-acceptance
 * LAB_ORIGIN may override the lab's default port 3021.
 */
import { createServer } from 'node:http';
import { readFile, stat, mkdir, writeFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ACCEPTANCE_SCREENS } from '../src/acceptance/screens.ts';

const outputArg = process.argv[2];
if (!outputArg) {
  console.error('Usage: node scripts/acceptance-shots.mjs <output-folder>');
  process.exit(2);
}
const output = resolve(outputArg);
const root = fileURLToPath(new URL('../dist/', import.meta.url));
const labOrigin = process.env.LAB_ORIGIN ?? 'http://127.0.0.1:3021';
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
let browser;
const results = [];
try {
  await stat(resolve(root, 'index.html'));
  if (!process.env.PLAYWRIGHT_MODULE) throw new Error('Set PLAYWRIGHT_MODULE to the installed Playwright index.mjs.');
  await mkdir(output, { recursive: true });
  await new Promise((ready, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', ready); });
  const { chromium } = await import(pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE)).href);
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE, args: ['--no-sandbox'] });
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const width of [1440, 390]) {
    for (const screen of ACCEPTANCE_SCREENS) {
      // Separate fresh contexts keep persisted rail widths and product choice out of comparisons.
      const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce', locale: 'en-GB', timezoneId: 'Europe/London', deviceScaleFactor: 1 });
      const issues = [];
      const shots = [];
      const measurements = [];
      try {
        for (const [side, url] of [
          ['lab', `${labOrigin}/v2r-v9/${screen.slug}.html`],
          ['rebuild', `${base}/?v9=on#/acceptance/${screen.slug}`],
        ]) {
          const page = await context.newPage();
          page.on('pageerror', error => issues.push(`${side}: ${error.message}`));
          const response = await page.goto(url, { waitUntil: 'networkidle' });
          if (!response?.ok()) throw new Error(`${side}: HTTP ${response?.status() ?? 'no response'} for ${url}`);
          await page.locator('main h1').first().waitFor();
          const brokenImages = await page.evaluate(async () => {
            await document.fonts.ready;
            await Promise.all([...document.images].map(image => image.decode().catch(() => {})));
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            return [...document.images].filter(image => !image.naturalWidth || !image.naturalHeight).map(image => image.currentSrc || image.src);
          });
          issues.push(...brokenImages.map(url => `${side}: image failed to load: ${url}`));
          if (side === 'rebuild') {
            const contract = await page.evaluate(() => ({ product: document.documentElement.dataset.product, den: document.documentElement.dataset.den, chrome: !!document.querySelector('.sr-topbar, [aria-label="Showroom"]') }));
            if (contract.product !== screen.product || contract.den !== 'v9' || contract.chrome) issues.push(`rebuild route contract: ${JSON.stringify(contract)}`);
          }
          measurements.push(await page.evaluate(side => ({ side, viewport: innerWidth, documentWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth), height: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight) }), side));
          // A viewport capture reproduces the supplied 1440 x 900 references and shows phone overflow honestly.
          shots.push(await page.screenshot({ animations: 'disabled' }));
          await page.close();
        }
        const comparison = await context.newPage();
        await comparison.setViewportSize({ width: width * 2, height: 900 });
        await comparison.setContent(`<html><head><style>html,body{margin:0;padding:0}body{display:grid;grid-template-columns:${width}px ${width}px}img{display:block;width:${width}px;height:900px}</style></head><body>${shots.map((shot, index) => `<img alt="${index ? 'Library rebuild, right' : 'Lab original, left'}" src="data:image/png;base64,${shot.toString('base64')}">`).join('')}</body></html>`);
        await comparison.evaluate(() => Promise.all([...document.images].map(image => image.decode())));
        const filename = `${screen.slug}-${width}.png`;
        await comparison.screenshot({ path: resolve(output, filename), animations: 'disabled' });
        const overflow = measurements.filter(item => item.documentWidth > item.viewport + 1);
        issues.push(...overflow.filter(item => item.side === 'rebuild').map(item => `rebuild: horizontal overflow ${item.documentWidth}px at ${item.viewport}px`));
        results.push({ screen: screen.slug, width, file: filename, issues, measurements, overflow });
        console.log(`${issues.length ? 'FAIL' : 'captured'} ${screen.slug} @ ${width}: ${filename}${overflow.length ? ` (${overflow.map(item => item.side).join(', ')} horizontal overflow)` : ''}`);
      } catch (error) {
        issues.push(error.message);
        results.push({ screen: screen.slug, width, issues, measurements });
        console.error(`FAIL ${screen.slug} @ ${width}: ${error.message}`);
      } finally { await context.close(); }
    }
  }
  await writeFile(resolve(output, 'report.json'), JSON.stringify(results, null, 2) + '\n');
  const failures = results.filter(result => result.issues.length).length;
  console.log(`acceptance: ${results.filter(result => result.file).length} comparisons, ${failures} failures; lab left, rebuild right`);
  process.exitCode = failures ? 1 : 0;
} catch (error) {
  console.error(`acceptance capture could not finish: ${error.message}`);
  process.exitCode = 2;
} finally {
  await browser?.close();
  if (server.listening) await new Promise(resolve => server.close(resolve));
}
