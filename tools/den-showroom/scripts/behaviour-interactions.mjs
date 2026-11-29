/** Browser proof for the behaviour pass: every finding the accessibility
 * review measured, replayed with the keyboard and the pointer against the built showroom.
 * Build first, then run with Playwright installed (or PLAYWRIGHT_MODULE=/absolute/index.mjs);
 * CHROMIUM_EXECUTABLE optionally selects an installed browser. No web server is needed:
 * Playwright fulfils requests from dist/, as forms-interactions.mjs does.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { axe } from './axe.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE || undefined });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const errors = [];
await context.route('http://den-kit.test/**', async route => {
  const pathname = new URL(route.request().url()).pathname;
  const file = resolve(dist, `.${pathname === '/' ? '/index.html' : pathname}`);
  assert.ok(file.startsWith(`${resolve(dist)}/`), 'asset stays inside the build');
  const contentType = ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' })[extname(file)] || 'application/octet-stream';
  try { await route.fulfill({ body: await readFile(file), contentType }); }
  catch { await route.fulfill({ status: 404, body: 'Missing build asset' }); }
});
const open = async (route, product = 'fennec') => {
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://den-kit.test/?product=${product}#${route}`);
  await page.locator('.sr-section').first().waitFor();
  return page;
};
const focused = page => page.evaluate(() => {
  const node = document.activeElement;
  return node ? `${node.tagName.toLowerCase()} ${node.getAttribute('aria-label') ?? node.textContent?.trim().slice(0, 40) ?? ''}` : 'none';
});
const pause = ms => new Promise(done => setTimeout(done, ms));

try {
  // 1. Combobox: focus and Enter choose nothing; Escape closes the list, then the dialog.
  let page = await open('/choosing-kit');
  const copy = page.getByRole('combobox', { name: 'Copy recipient', exact: true });
  await copy.focus();
  assert.equal(await copy.getAttribute('aria-expanded'), 'false', 'focus alone opens nothing');
  await page.keyboard.press('Enter');
  assert.equal(await copy.inputValue(), '', 'a bare Enter picks nothing');
  await page.keyboard.press('ArrowDown');
  assert.equal(await copy.getAttribute('aria-expanded'), 'true');
  assert.match(await copy.getAttribute('aria-activedescendant'), /-options-0$/);
  assert.equal(await page.locator('.fx-choosing-option[data-active="keys"]').evaluate(node => getComputedStyle(node).outlineStyle), 'solid', 'the keys draw the ring');
  assert.match(await copy.locator('xpath=ancestor::div[contains(@class,"fx-choosing")][1]/span[@role="status"]').textContent(), /options available/);
  await page.keyboard.press('Escape');
  await page.keyboard.type('mar');
  assert.match(await copy.getAttribute('aria-activedescendant'), /-options-0$/, 'typing highlights the first match');
  await page.keyboard.press('Enter');
  assert.equal(await copy.inputValue(), 'Marcus Ellery');
  await page.getByRole('button', { name: 'Add a copy recipient', exact: true }).click();
  const recipient = page.getByRole('combobox', { name: 'Recipient', exact: true });
  await recipient.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('dialog[open]').count(), 1, 'the first Escape closes the list only');
  await page.keyboard.press('Escape');
  await pause(350);
  assert.equal(await page.locator('dialog[open]').count(), 0, 'the second Escape closes the dialog');
  console.log('1. Combobox: passed');
  await page.close();

  // 2 and 3. A busy ConfirmDialog holds against every Escape and keeps its focus.
  page = await open('/actions-kit');
  await page.getByRole('button', { name: "Revoke Marcus's link", exact: true }).click();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  assert.match(await focused(page), /^button Revoke link/, 'busy keeps the focus on the pressed button');
  assert.equal(await page.locator('dialog[open] [role="status"]').textContent(), 'Revoking the link…');
  for (let press = 0; press < 3; press++) await page.keyboard.press('Escape');
  assert.equal(await page.locator('dialog[open][role="alertdialog"]').count(), 1, 'three Escapes and still open');
  console.log('2. ConfirmDialog: passed');
  await page.close();

  // 3 and 5. Clearing a selection sends focus to select-all; the count is announced from the first pick.
  page = await open('/table-kit');
  const table = page.locator('.fx-table-frame').filter({ has: page.getByRole('table', { name: 'Forms in Northwind workspace' }) });
  const status = table.locator('.fx-sr-only[role="status"]').first();
  assert.equal(await status.textContent(), '', 'the status is mounted before the first pick');
  await table.locator('tbody input[type="checkbox"]').first().focus();
  await page.keyboard.press('Space');
  assert.match(await status.textContent(), /^1 selected of \d+$/);
  await table.getByRole('button', { name: 'Clear selection', exact: true }).focus();
  await page.keyboard.press('Enter');
  await pause(100);
  assert.match(await focused(page), /Select all rows/, 'focus goes to select-all, not <body>');
  console.log('3. BulkBar: passed');
  await page.close();

  // 3 and 4. Toasts: an Undo toast keeps no clock, F8 reaches it, and its focus goes home.
  page = await open('/feedback-kit');
  const resolveButton = page.getByRole('button', { name: 'Resolve the conversation', exact: true });
  await resolveButton.focus();
  await page.keyboard.press('Enter');
  await page.mouse.move(2, 2);
  await pause(6000);
  assert.equal(await page.locator('.fx-toast:not([data-leaving])', { hasText: 'Conversation resolved.' }).count(), 1, 'an Undo toast outlives five seconds');
  await page.keyboard.press('F8');
  assert.match(await focused(page), /^button Undo/, 'F8 reaches the newest toast');
  await page.keyboard.press('Enter');
  await pause(100);
  assert.match(await focused(page), /Resolve the conversation/, 'Undo hands the focus back');
  await page.getByRole('button', { name: 'Move the deal', exact: true }).click();
  // The newest success toast: an undone one may still be leaving the stack, and reading it races its removal.
  assert.equal(await page.locator('.fx-toast-success:not([data-leaving]) .fx-toast-glyph svg path').last().evaluate(node => getComputedStyle(node).animationName), 'ico-draw');
  console.log('4. Toaster: passed');
  await page.close();

  // 7. Tooltip: described at once on keyboard focus, and it can be hovered.
  page = await open('/actions-kit');
  const download = page.locator('[role="toolbar"][aria-label="Document tools"] button').first();
  await page.keyboard.press('Tab');
  await download.focus();
  assert.ok(await download.getAttribute('aria-describedby'), 'described as focus lands');
  await download.blur();
  await download.hover();
  await pause(400);
  const tip = page.locator('.fx-tooltip:popover-open');
  const box = await tip.boundingBox();
  assert.ok(box.width < 300, `the hint is as wide as its words (${box.width}px)`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 });
  await pause(200);
  assert.equal(await tip.count(), 1, 'the hint stays while the pointer rests on it');
  await page.mouse.move(box.x + box.width + 400, box.y + box.height / 2);
  await pause(200);
  assert.equal(await page.locator('.fx-tooltip:popover-open', { hasText: 'Download PDF' }).count(), 0, 'and goes once the pointer leaves both');
  console.log('7. Tooltip: passed');
  await page.close();

  // 9. Submenus by keyboard and by pointer.
  page = await open('/marks-kit');
  const deal = page.locator('.fx-menu-button', { hasText: 'Halcyon Health' });
  await deal.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  assert.match(await focused(page), /^button Discovery/);
  await page.keyboard.press('ArrowLeft');
  assert.match(await focused(page), /^button Move to stage/);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  assert.match(await focused(page), /^button Move to stage/, 'Escape closes the submenu alone');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await pause(250);
  assert.equal(await page.locator('.fx-menu:popover-open').count(), 0, 'choosing closes every level');
  assert.match(await focused(page), /Halcyon Health/);
  await deal.click();
  const row = await page.locator('.fx-popover .fx-menu-sub-trigger', { hasText: 'Move to stage' }).boundingBox();
  await page.mouse.move(row.x + 20, row.y + row.height / 2, { steps: 3 });
  await pause(320);
  const panel = await page.locator('.fx-menu[aria-label="Move to stage"]').boundingBox();
  await page.mouse.move(row.x + row.width - 8, row.y + row.height / 2, { steps: 3 });
  await page.mouse.move(panel.x + 40, panel.y + panel.height - 16, { steps: 12 });
  await pause(200);
  assert.equal(await page.locator('.fx-menu[aria-label="Move to stage"]:popover-open').count(), 1, 'the diagonal keeps the submenu');
  console.log('9. Submenus: passed');
  await page.close();

  // 10. Tree: one interactive element per item.
  page = await open('/lists-kit');
  const tree = page.getByRole('tree', { name: 'Sales knowledge' });
  assert.equal(await tree.locator('[role="treeitem"] :is(a, button, [tabindex])').count(), 0);
  console.log('10. Tree: passed');
  await page.close();

  // 11. Touch targets at 390px.
  page = await open('/forms');
  await page.setViewportSize({ width: 390, height: 844 });
  for (const size of await page.locator('.fx-number-step').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()).map(r => [r.width, r.height]))) {
    assert.ok(size[0] >= 24 && size[1] >= 24, `stepper ${size}`);
  }
  await page.close();
  page = await open('/dates-kit');
  for (const size of await page.locator('.fx-date-action').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()).map(r => [r.width, r.height]))) {
    assert.ok(size[0] >= 24 && size[1] >= 24, `date action ${size}`);
  }
  console.log('11. Touch targets: passed');
  await page.close();

  // 12. A board move at its edge says so.
  page = await open('/views-kit');
  await page.locator('.fx-board-frame [data-board-card] [data-board-move]').first().focus();
  await page.keyboard.press('Alt+ArrowUp');
  assert.match(await page.locator('.fx-board-frame > [role="status"]').first().textContent(), /is already first in/);
  console.log('12. Board: passed');
  await page.close();

  // 8. Forced colours keep the state marks.
  page = await open('/choosing-kit');
  await page.emulateMedia({ forcedColors: 'active' });
  const marks = await page.evaluate(() => {
    const look = node => { const s = getComputedStyle(node); return [s.outlineStyle, s.outlineColor, s.borderTopColor].join(' '); };
    return { pressed: look(document.querySelector('.fx-toggle[aria-pressed="true"]')), plain: look(document.querySelector('.fx-toggle[aria-pressed="false"]')) };
  });
  assert.notEqual(marks.pressed, marks.plain, 'a pressed toggle differs from a plain one');
  await page.close();
  page = await open('/navigation');
  await page.emulateMedia({ forcedColors: 'active' });
  const bar = await page.locator('.fx-tabs:not([data-variant="pills"]) .fx-tab[data-current]').first().evaluate(node => getComputedStyle(node, '::after').backgroundColor);
  const ground = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert.notEqual(bar, ground, 'the current tab keeps its bar');
  console.log('8. Forced colours: passed');
  await page.close();

  // 13. Go to (owner): the letters rest hidden, each row's tooltip says its chord, G lights
  // them with "Go to…", a letter goes there, Escape and the gap leave it, and a field or a dialog never arms.
  page = await open('/frame', 'library');
  const railKeys = page.locator('aside.fx-rail .fx-rail-key');
  const lit = () => railKeys.evaluateAll(nodes => nodes.filter(node => node.checkVisibility()).length);
  const hint = page.locator('.fx-go-hint:not(.sr-go-hint-specimen)');
  const armed = () => page.evaluate(() => document.documentElement.hasAttribute('data-fx-go'));
  assert.ok(await railKeys.count() > 10, 'the rail has its letters');
  assert.equal(await lit(), 0, 'at rest the rail draws no letter');
  assert.equal(await page.locator('aside.fx-rail a[aria-keyshortcuts="g o"]').getAttribute('title'), 'Overview (G then O)');
  await page.locator('main h1').first().click();
  await page.keyboard.press('g');
  assert.equal(await armed(), true);
  assert.equal(await lit(), await railKeys.count(), 'G lights every letter');
  assert.equal(await hint.textContent(), 'GGo to…');
  assert.ok(await hint.evaluate(node => node.checkVisibility()), 'and draws the hint');
  await page.keyboard.press('Escape');
  assert.equal(await armed(), false, 'Escape leaves go mode');
  assert.equal(await lit(), 0);
  assert.equal(await hint.count(), 0);
  await page.keyboard.press('g');
  await pause(2300);
  assert.equal(await armed(), false, 'two seconds leave it');
  assert.equal(await lit(), 0);
  await page.keyboard.press('h');
  assert.equal(await page.evaluate(() => location.hash), '#/frame', 'a letter after the gap does nothing');
  // Every letter drawn, on the rail and in the page's armed specimen, goes where its row does.
  const drawn = await page.locator('a:has(> .fx-rail-key)').evaluateAll(links => links.map(link => [link.getAttribute('aria-keyshortcuts'), link.querySelector('.fx-rail-key').textContent, link.getAttribute('href')]));
  assert.ok(drawn.length > 25);
  for (const [chord, letter, href] of new Map(drawn.map(row => [row[0], row])).values()) {
    assert.equal(chord, `g ${letter.toLowerCase()}`, `${href} draws ${letter} and listens for ${chord}`);
    await page.keyboard.press('g');
    await page.keyboard.press(letter.toLowerCase());
    await page.waitForFunction(target => location.hash === target, href, { timeout: 3_000 });
  }
  await page.locator('aside.fx-rail input[data-fx-search]').focus();
  await page.keyboard.press('g');
  assert.equal(await armed(), false, 'g in a field types g');
  assert.equal(await page.locator('aside.fx-rail input[data-fx-search]').inputValue(), 'g');
  await page.locator('aside.fx-rail input[data-fx-search]').fill('');
  await page.close();
  page = await open('/actions-kit', 'library');
  // Opened from right-aligned content (a table's last cell), a dialog keeps its own alignment.
  const review = page.getByRole('button', { name: 'Review signing order', exact: true }).first();
  await review.evaluate(node => { node.parentElement.style.textAlign = 'right'; });
  await review.click();
  await page.locator('dialog[open]').waitFor();
  assert.equal(await page.locator('dialog[open]').evaluate(node => getComputedStyle(node).textAlign), 'start', 'a dialog does not inherit its opener\'s alignment');
  await page.keyboard.press('g');
  assert.equal(await armed(), false, 'a dialog never arms it');
  await page.keyboard.press('Escape');
  await page.locator('main h1').first().click();
  await page.keyboard.press('?');
  const go = page.locator('.fx-help .fx-help-go + .fx-help-keys');
  await go.waitFor();
  assert.equal(await go.locator('div', { hasText: 'Overview' }).locator('dd').textContent(), 'Gthen O', 'Help lists the same chord');
  await page.close();
  // Without v9 the keys work and nothing new is drawn.
  page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://den-kit.test/?product=fennec&v9=off#/frame');
  await page.locator('.sr-section').first().waitFor();
  await page.locator('main h1').first().click();
  await page.keyboard.press('g');
  assert.equal(await armed(), true);
  assert.equal(await page.locator('.fx-go-hint, aside.fx-rail .fx-rail-key').count(), 0, 'off v9: no hint and no letters');
  await page.keyboard.press('o');
  await page.waitForFunction(() => location.hash === '#/overview', null, { timeout: 3_000 });
  console.log('13. Go to: passed');
  await page.close();

  // 14. A filter's name starts with what its button shows (WCAG 2.5.3).
  page = await open('/kit');
  const filter = page.locator('.fx-filter-trigger', { has: page.locator('.fx-filter-count') }).first();
  assert.equal(await filter.getAttribute('aria-label'), 'Filter 1 active');
  assert.equal(await filter.evaluate(node => node.innerText.replace(/\s+/g, ' ').trim()), 'Filter 1');
  const named = await page.evaluate(() => document.querySelectorAll('.fx-filter-trigger').length);
  assert.ok(named > 0);
  const { violations } = await axe(page, { include: '.fx-filter-menu' });
  assert.deepEqual(violations, []);
  const mismatch = await page.evaluate(async () => (await window.axe.run('.fx-filter-menu', { runOnly: ['label-content-name-mismatch'] })).violations.length);
  assert.equal(mismatch, 0, 'label-content-name-mismatch holds');
  console.log('14. Filter name: passed');
  await page.close();

  assert.deepEqual(errors, []);
  console.log('Behaviour browser interactions passed.');
} finally {
  await browser.close();
}
