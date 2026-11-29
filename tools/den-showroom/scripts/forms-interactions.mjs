/** Browser proof for Group 1. Build first, then run this file with Playwright
 * installed in the environment (or PLAYWRIGHT_MODULE=/absolute/path/index.mjs).
 * CHROMIUM_EXECUTABLE optionally selects an already installed browser.
 * No web server is needed: Playwright fulfils requests from the built showroom.
 * Screenshots go to FORMS_PROOF_DIR, default /tmp/den-kit-forms-proof.
 * axe-core comes from AXE_CORE or the showroom's devDependency (scripts/axe.mjs):
 * the two working forms this script drives must have no WCAG A or AA violation,
 * and the rest of the page's findings are printed (scripts/axe-check.mjs gates them).
 */
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { axe, describe } from './axe.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const proof = process.env.FORMS_PROOF_DIR || '/tmp/den-kit-forms-proof';
await mkdir(proof, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE || undefined });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
await page.route('http://den-kit.test/**', async route => {
  const pathname = new URL(route.request().url()).pathname;
  const file = resolve(dist, `.${pathname === '/' ? '/index.html' : pathname}`);
  assert.ok(file.startsWith(`${resolve(dist)}/`), 'asset stays inside the build');
  const contentType = ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' })[extname(file)] || 'application/octet-stream';
  try { await route.fulfill({ body: await readFile(file), contentType }); }
  catch { await route.fulfill({ status: 404, body: 'Missing build asset' }); }
});
const section = title => page.locator('.sr-section').filter({ has: page.locator('h2.sr-h2', { hasText: new RegExp(`^${title}$`) }) });
const formData = form => form.evaluate(node => Object.fromEntries(new FormData(node)));
try {
  await page.goto('http://den-kit.test/?product=pampas#/forms');
  await page.getByRole('heading', { name: 'Form controls', exact: true }).waitFor();
  const form = page.locator('#form-behaviour');
  const controlled = form.getByRole('textbox', { name: 'Document name', exact: true });
  const uncontrolled = form.getByRole('textbox', { name: "Signer's company", exact: true });
  await controlled.fill('Changed');
  await uncontrolled.fill('Different');
  await form.getByRole('radio', { name: /^Organisation/ }).check();
  await form.getByRole('checkbox', { name: 'Inbox', exact: true }).check();
  await form.getByRole('button', { name: 'Reset form', exact: true }).click();
  assert.equal(await controlled.inputValue(), 'Changed', 'controlled value survives reset');
  assert.equal(await uncontrolled.inputValue(), 'Lumenworks', 'uncontrolled default restored');
  assert.equal((await formData(form))['controlled-plan'], 'organisation', 'controlled radio reset stays current');
  assert.equal(await form.getByRole('checkbox', { name: 'Inbox', exact: true }).isChecked(), false);
  const clear = controlled.locator('..').getByRole('button', { name: 'Clear', exact: true });
  const before = Number(await form.locator('[data-change-count]').getAttribute('data-change-count'));
  await clear.click();
  assert.equal(await controlled.inputValue(), '');
  assert.equal(await controlled.evaluate(node => node === document.activeElement), true, 'clear refocuses');
  assert.equal(Number(await form.locator('[data-change-count]').getAttribute('data-change-count')), before + 1, 'clear emits native change once');

  const fixed = form.getByRole('spinbutton', { name: 'Signers', exact: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    await fixed.fill('5a');
    assert.equal(await fixed.inputValue(), '5');
    assert.equal(await fixed.evaluate(node => node.checkValidity()), true, 'rejected controlled drafts leave the restored value valid');
  }
  const number = form.getByRole('spinbutton', { name: 'Reminder after, in days', exact: true });
  await number.fill('oops');
  assert.equal(await number.evaluate(node => node.checkValidity()), false, 'invalid text cannot submit');
  await number.press('Enter');
  assert.equal(await form.locator('output').textContent(), '', 'invalid Enter cannot submit');
  await number.fill('99');
  assert.equal(await number.evaluate(node => node.checkValidity()), false, 'bounds validate while focused');
  await number.press('Tab');
  assert.equal(await number.inputValue(), '10.0', 'blur clamps');
  await number.fill('2');
  await number.press('ArrowUp');
  assert.equal(await number.inputValue(), '2.5');
  await number.press('Shift+ArrowUp');
  assert.equal(await number.inputValue(), '7.5');
  await number.press('PageDown');
  assert.equal(await number.inputValue(), '2.5');
  await number.press('Home');
  assert.equal(await number.inputValue(), '0.0');
  await number.press('End');
  assert.equal(await number.inputValue(), '10.0');
  await number.fill('');
  assert.equal(await number.evaluate(node => node.checkValidity()), true, 'empty optional numbers are valid');

  const password = section('PasswordInput').locator('input').first();
  const toggle = password.locator('..').getByRole('button', { name: 'Show password' });
  const secret = await password.inputValue();
  await toggle.click();
  assert.equal(await password.getAttribute('type'), 'text');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(await password.inputValue(), secret);
  await toggle.click();
  assert.equal(await password.getAttribute('type'), 'password');

  const settings = page.locator('#workspace-settings-form');
  const plan = settings.getByRole('radio').first();
  await plan.focus();
  await plan.press('ArrowRight');
  assert.equal((await formData(settings)).plan, 'organisation');
  const digest = settings.getByRole('switch', { name: /^Weekly digest/ });
  await digest.focus();
  await digest.press('Space');
  assert.equal(await digest.isChecked(), true);
  await settings.getByRole('button', { name: 'Save changes', exact: true }).click();
  assert.match(await settings.locator('output').textContent(), /Organisation plan/);
  await settings.getByRole('button', { name: 'Reset changes', exact: true }).click();
  assert.equal((await formData(settings)).plan, 'team');
  assert.equal(await digest.isChecked(), false);

  const count = section('Textarea').locator('.sr-specimen').filter({ hasText: 'Soft limit exceeded' });
  assert.equal(await count.locator('textarea').getAttribute('maxlength'), null);
  await count.locator('textarea').fill('A'.repeat(101));
  assert.equal(await count.locator('.fx-textarea-count').getAttribute('data-tone'), 'danger');
  const growing = section('Textarea').locator('textarea[data-autogrow]').first();
  const height = await growing.evaluate(node => node.getBoundingClientRect().height);
  await growing.fill(Array(12).fill('A complete line of notes.').join('\n'));
  assert.ok(await growing.evaluate(node => node.getBoundingClientRect().height) > height, 'textarea grows');

  const inherited = section('Fieldset').locator('fieldset[disabled]');
  assert.equal(await inherited.locator('input').first().isDisabled(), true);
  assert.equal(await inherited.locator('.fx-input-wrap').evaluate(node => getComputedStyle(node).cursor), 'not-allowed');
  const readonly = section('RadioGroup').locator('.sr-specimen').filter({ has: page.locator('.sr-caption', { hasText: /^Read-only$/ }) });
  const checked = readonly.locator('input:checked');
  await checked.focus();
  const selected = await checked.inputValue();
  await checked.press('ArrowDown');
  assert.equal(await readonly.locator('input:checked').inputValue(), selected);

  // The forms this script has just driven, after every interaction above.
  for (const form of ['#form-behaviour', '#workspace-settings-form']) {
    const { violations } = await axe(page, { include: form });
    assert.deepEqual(violations, [], `${form} has WCAG violations:\n${describe(violations)}`);
  }
  const whole = await axe(page, { exclude: ['.sr-do-dont > .sr-specimen:last-child', '.sr-stage'] });
  if (whole.violations.length) console.log(`axe, the rest of /forms:\n${describe(whole.violations)}`);

  // The suite's bare slash shortcut targets a native search input.
  await page.locator('h1').click();
  await page.keyboard.press('/');
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-fx-search')), true);
  for (const product of ['fennec', 'corsac', 'pampas', 'recall', 'communications', 'cape', 'library']) {
    await page.goto(`http://den-kit.test/?product=${product}#/forms`);
    await page.locator('#workspace-settings-form').waitFor();
    await page.evaluate(() => document.fonts.ready);
    const metrics = await page.evaluate(() => {
      const lin = v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
      const luminance = css => { const a = css.match(/[\d.]+/g).slice(0, 3).map(v => lin(Number(v) / 255)); return a[0] * .2126 + a[1] * .7152 + a[2] * .0722; };
      const ratio = (a, b) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
      const node = document.querySelector('#workspace-settings input[role="switch"]:not(:checked)');
      const sw = getComputedStyle(node);
      const ground = getComputedStyle(document.querySelector('.fx-input-wrap')).backgroundColor;
      return { offTrackContrast: ratio(sw.backgroundColor, ground) };
    });
    assert.ok(metrics.offTrackContrast >= 3, `${product}: off switch contrast ${metrics.offTrackContrast}`);
    const name = page.locator('#workspace-settings input[name="name"]');
    await name.focus();
    assert.equal(await name.locator('..').evaluate(node => getComputedStyle(node).outlineWidth), '2px', `${product}: wrapper ring`);
    await page.locator('#workspace-settings-form').screenshot({ path: `${proof}/${product}-settings.png` });
    console.log(`${product}: focus and off-track contrast passed (${metrics.offTrackContrast.toFixed(2)}:1)`);
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await page.locator('.fx-kit-spinner').first().evaluate(node => getComputedStyle(node).animationName), 'none');
  assert.equal(await page.locator('.fx-switch').first().evaluate(node => getComputedStyle(node, '::after').transitionDuration), '0s');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.locator('#workspace-settings-form').evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'settings fit a narrow viewport');
  await page.locator('#workspace-settings-form').screenshot({ path: `${proof}/narrow-settings.png` });
  assert.deepEqual(errors, []);
  console.log('Form browser interactions and seven-product screenshots passed.');
} finally {
  await browser.close();
}
