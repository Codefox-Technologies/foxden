/** G11, Escape always works: in a real browser, Escape closes
 * every dialog, drawer, confirm, popover, menu, context menu and the palette, and the focus goes back
 * to what opened it. Build tools/den-showroom, then run with PLAYWRIGHT_MODULE pointing to
 * Playwright; CHROMIUM_EXECUTABLE optionally selects an installed browser. No server: Playwright
 * fulfils requests from the build.
 * tests/quality-gates.test.mjs holds the same contract in the source for `npm test`.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dist = fileURLToPath(new URL('../../../tools/den-showroom/dist/', import.meta.url));
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
await context.route('http://den-kit.test/**', async route => {
  const pathname = new URL(route.request().url()).pathname;
  const file = resolve(dist, `.${pathname === '/' ? '/index.html' : pathname}`);
  assert.ok(file.startsWith(`${resolve(dist)}/`));
  const contentType = ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' })[extname(file)] || 'application/octet-stream';
  try { await route.fulfill({ body: await readFile(file), contentType }); }
  catch { await route.fulfill({ status: 404, body: 'Missing build asset' }); }
});
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const open = async (route) => {
  await page.goto('about:blank');
  await page.goto(`http://den-kit.test/?product=corsac#${route}`);
  await page.locator('.sr-section').first().waitFor();
};
const visible = (selector) => page.locator(`${selector} >> visible=true`);
const isFocused = (locator) => locator.evaluate(node => node === document.activeElement || node.contains(document.activeElement));
const checked = [];

/** Opens an overlay with `press`, waits for `surface`, presses Escape, and checks it went and the focus came home. */
async function escapes(name, trigger, surface, press = () => trigger.click()) {
  await trigger.scrollIntoViewIfNeeded();
  // Showroom pages also draw still pictures of open overlays; the one this press opened is the new one.
  const before = await page.locator(surface).evaluateAll(nodes => nodes.filter(node => node.checkVisibility()).length);
  await press();
  await page.waitForFunction(([selector, count]) => [...document.querySelectorAll(selector)].filter(node => node.checkVisibility()).length > count, [surface, before], { timeout: 3_000 });
  await page.keyboard.press('Escape');
  await page.waitForFunction(([selector, count]) => [...document.querySelectorAll(selector)].filter(node => node.checkVisibility()).length === count, [surface, before], { timeout: 3_000 });
  assert.equal(await isFocused(trigger), true, `${name}: the focus goes back to its trigger`);
  checked.push(name);
}

try {
  await open('/actions-kit');
  await escapes('Dialog', page.getByRole('button', { name: 'Review signing order', exact: true }).first(), 'dialog[open]');
  await escapes('Drawer', page.getByRole('button', { name: 'Show activity', exact: true }).first(), 'dialog[open]');
  await escapes('Popover', page.getByRole('button', { name: 'Why is Marcus waiting?', exact: true }).first(), '.fx-popover');
  await escapes('Tooltip', page.getByRole('button', { name: 'Download a signed copy', exact: true }).first(), '[role="tooltip"]', () => page.getByRole('button', { name: 'Download a signed copy', exact: true }).first().focus());

  await open('/quality');
  await escapes('ConfirmDialog', page.getByRole('button', { name: 'Void document', exact: true }), '[role="alertdialog"]');
  await escapes('Help', page.locator('main button[aria-keyshortcuts="?"]').last(), '.fx-help');

  await open('/marks-kit');
  await escapes('Menu', page.getByRole('button', { name: /^Sort/ }).first(), '[role="menu"]');

  await open('/choosing-kit');
  const target = page.getByRole('button', { name: 'Q4 Renewal Order Form', exact: true });
  await escapes('ContextMenu', target, '[role="menu"]', () => target.click({ button: 'right' }));

  await open('/actions-kit');
  const body = page.locator('main h1').first();
  await body.click();
  await page.keyboard.press('ControlOrMeta+k');
  await visible('dialog[open] input[role="combobox"]').first().waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog[open] input[role="combobox"]'), null, { timeout: 3_000 });
  checked.push('CommandPalette');

  assert.deepEqual(errors, [], 'no page errors');
  console.log(`G11: Escape closed and returned the focus for ${checked.length} overlays: ${checked.join(', ')}.`);
} finally {
  await browser.close();
}
