/** The phone drawer is modal (react/Rail.tsx): open, Tab and Shift+Tab stay inside it however many times they are
 * pressed, the page beside it is inert, Escape closes it and the focus goes back to the menu button, and a tap on the
 * scrim still closes it. On Library at 390px the 16th Tab left the open drawer for the page beneath while the menu
 * button still said expanded. Build tools/den-showroom, then run with PLAYWRIGHT_MODULE pointing to Playwright;
 * CHROMIUM_EXECUTABLE optionally selects an installed browser. No server: Playwright fulfils requests from the build,
 * as escape.browser.mjs does.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dist = fileURLToPath(new URL('../../../tools/den-showroom/dist/', import.meta.url));
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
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

const menu = page.locator('.fx-topbar .fx-menu-btn[aria-expanded]');
const inDrawer = () => page.evaluate(() => !!document.activeElement?.closest('.fx-drawer'));
const openDrawer = async () => {
  await menu.click();
  await page.locator('.fx-drawer.fx-drawer-open[aria-modal="true"]').waitFor();
  assert.equal(await inDrawer(), true, 'opening moves the focus into the drawer');
};

try {
  for (const slug of ['library-documents', 'corsac-documents']) {
    await page.goto('about:blank');
    await page.goto(`http://den-kit.test/#/acceptance/${slug}`);
    await menu.waitFor();
    const inertAtRest = await page.evaluate(() => [...document.querySelectorAll('[inert]:not(.fx-drawer)')].map(n => n.outerHTML.slice(0, 80)));
    await openDrawer();
    const stops = await page.evaluate(() => document.querySelectorAll('.fx-drawer a[href], .fx-drawer button').length);
    for (let i = 1; i <= stops + 5; i++) {
      await page.keyboard.press('Tab');
      assert.equal(await inDrawer(), true, `${slug}: Tab ${i} left the open drawer`);
    }
    for (let i = 1; i <= 5; i++) {
      await page.keyboard.press('Shift+Tab');
      assert.equal(await inDrawer(), true, `${slug}: Shift+Tab ${i} left the open drawer`);
    }
    assert.equal(await page.evaluate(() => !!document.querySelector('main')?.closest('[inert]')), true, `${slug}: the page beside the open drawer is inert`);
    assert.equal(await menu.getAttribute('aria-expanded'), 'true');

    await page.keyboard.press('Escape');
    await page.locator('.fx-drawer:not(.fx-drawer-open)').waitFor({ state: 'attached' });
    assert.equal(await menu.getAttribute('aria-expanded'), 'false', `${slug}: Escape closes the drawer`);
    assert.equal(await menu.evaluate(node => node === document.activeElement), true, `${slug}: the focus goes back to the menu button`);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('[inert]:not(.fx-drawer)')].map(n => n.outerHTML.slice(0, 80))), inertAtRest, `${slug}: closing gives the page back`);
    assert.equal(await page.locator('.fx-drawer[role], .fx-drawer[aria-modal]').count(), 0, `${slug}: the closed drawer keeps its old markup`);

    await openDrawer();
    await page.mouse.click(380, 420);
    await page.locator('.fx-drawer:not(.fx-drawer-open)').waitFor({ state: 'attached' });
    assert.equal(await menu.getAttribute('aria-expanded'), 'false', `${slug}: a tap on the scrim closes the drawer`);
  }
  assert.deepEqual(errors, [], 'no page errors');
  console.log('The phone drawer holds the focus, makes the page inert, and Escape or the scrim closes it.');
} finally {
  await browser.close();
}
