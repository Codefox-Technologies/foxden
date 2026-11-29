/** Serve dist and measure every registered route: no page overflows, and nothing is open on arrival that nobody
 * opened. No Vite process is needed.
 * PLAYWRIGHT_MODULE=/absolute/path/index.mjs CHROMIUM_EXECUTABLE=/path/chrome npm run test:overflow
 * PRODUCTS=pampas is useful for a quick local diagnosis; the default checks all seven.
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = fileURLToPath(new URL('../dist/', import.meta.url));
const source = await readFile(new URL('../src/pages/pages-list.ts', import.meta.url), 'utf8');
const routes = [...source.matchAll(/href: "([^"]+)"/g)].map(match => match[1]);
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
let browser;
let failures = 0;
let measured = 0;
try {
  await new Promise((ready, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', ready); });
  const module = process.env.PLAYWRIGHT_MODULE;
  if (!module) throw new Error('Set PLAYWRIGHT_MODULE to the installed Playwright index.mjs.');
  const { chromium } = await import(pathToFileURL(resolve(module)).href);
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const product of products) {
      for (const route of routes) {
        errors.length = 0;
        await page.goto(`http://127.0.0.1:${server.address().port}/?product=${product}&v9=on#${route}`, { waitUntil: 'networkidle' });
        await page.locator('main h1').first().waitFor();
        await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
        const result = await page.evaluate(() => {
          const viewport = document.documentElement.clientWidth;
          const documentWidth = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
          const offenders = documentWidth > viewport + 1 ? [...document.querySelectorAll('main *')].filter(el => {
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.right > viewport + 1;
          }).slice(0, 12).map(el => ({ tag: el.tagName, class: String(el.className), width: Math.round(el.getBoundingClientRect().width) })) : [];
          // Nothing floats open that nobody opened: an example drawn open (the editor's / menu) sat in the
          // top layer over every page that showed it, the catalogue's thumbnails among them.
          // Inert containers count: the catalogue's thumbnails are inert, and a popover opened inside one still
          // reaches the top layer.
          const floating = [...document.querySelectorAll('[popover], dialog')].filter(el => {
            let open = false;
            try { open = el.matches(':popover-open') || (el instanceof HTMLDialogElement && el.open); } catch { open = false; }
            const rect = el.getBoundingClientRect();
            return open && rect.width > 1 && rect.height > 1;
          }).map(el => `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}: ${(el.textContent ?? '').trim().slice(0, 40)}`);
          return { viewport, documentWidth, offenders, floating };
        });
        measured++;
        if (result.documentWidth > result.viewport + 1 || result.floating.length || errors.length) {
          failures++;
          console.log(`FAIL ${product} ${route} @ ${width}: ${JSON.stringify({ ...result, errors })}`);
        }
      }
      console.log(`checked ${product} at ${width}px (${routes.length} routes)`);
    }
  }
  console.log(`overflow: ${measured} pages measured, ${failures} failures`);
  process.exitCode = failures ? 1 : 0;
} catch (error) {
  console.error(`overflow check could not finish: ${error.message}`);
  process.exitCode = 2;
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
