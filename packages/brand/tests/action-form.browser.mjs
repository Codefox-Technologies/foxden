/** G7, a refusal keeps what was typed (react/ActionForm.tsx). React 19 resets a `<form action>` after every
 * submission, refused or not: on Library's settings a name of only spaces came back "Enter your name." with the field
 * reverted, and a wrong current password emptied both password fields. In a real browser this submits a form whose
 * action refuses, and checks the typed values stay and the refusal takes the focus; that a success still resets; that
 * a second submit while one is in flight does nothing; and that an `onSubmit` which prevents the default stops it.
 * Run with PLAYWRIGHT_MODULE pointing to Playwright (or NODE_PATH=$(npm root -g)); CHROMIUM_EXECUTABLE optionally
 * selects an installed browser. No server and no showroom build: the page is bundled here with the showroom's esbuild
 * and React (`npm ci` in tools/den-showroom first).
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../tools/den-showroom/', import.meta.url));
const require = createRequire(`${root}package.json`);
const { build } = require('esbuild');
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');

const entry = `
import { createRoot } from 'react-dom/client';
import { ActionForm, SubmitButton } from '../react/ActionForm.tsx';
window.calls = 0;
window.gate = false;
const settings = async (_prev, data) => {
  window.calls++;
  await new Promise((done) => setTimeout(done, 400));
  if (!String(data.get('name')).trim()) return { error: 'Enter your name.' };
  if (data.get('current') === 'throw') throw new Error('The server is having a moment.');
  if (data.get('current') !== 'right') return { error: 'That is not your current password.' };
  return { notice: 'Saved.' };
};
function Screen() {
  return (
    <ActionForm action={settings} onSubmit={(event) => { if (window.gate) event.preventDefault(); }}>
      <input name="name" aria-label="Name" defaultValue="Dana" />
      <input name="current" type="password" aria-label="Current password" />
      <input name="next" type="password" aria-label="New password" />
      <SubmitButton pendingLabel="Saving">Save</SubmitButton>
    </ActionForm>
  );
}
createRoot(document.getElementById('root')).render(<Screen />);
`;
const { outputFiles } = await build({
  stdin: { contents: entry, loader: 'tsx', resolveDir: fileURLToPath(new URL('.', import.meta.url)) },
  bundle: true, write: false, format: 'iife', jsx: 'automatic', nodePaths: [`${root}node_modules`],
  define: { 'process.env.NODE_ENV': '"development"' }, logLevel: 'silent',
});
const script = outputFiles[0].text;

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
const field = (name) => page.getByLabel(name, { exact: true });
const values = () => Promise.all(['Name', 'Current password', 'New password'].map((name) => field(name).inputValue()));
const settled = () => page.waitForFunction(() => !document.querySelector('form[aria-busy]'), null, { timeout: 5_000 });
const open = async () => {
  await page.setContent('<!doctype html><title>t</title><div id="root"></div>');
  await page.addScriptTag({ content: script });
  await field('Name').waitFor();
};
const typeAndSave = async (name, current, next) => {
  await field('Name').fill(name);
  await field('Current password').fill(current);
  await field('New password').fill(next);
  await page.getByRole('button', { name: 'Save' }).click();
  await page.locator('form[aria-busy]').waitFor();
  await settled();
};

try {
  await open();
  await typeAndSave('   ', 'wrong', 'n3w-passphrase');
  const alert = page.getByRole('alert');
  assert.equal(await alert.textContent(), 'Enter your name.');
  assert.deepEqual(await values(), ['   ', 'wrong', 'n3w-passphrase'], 'a refused name keeps what was typed');
  assert.equal(await alert.evaluate((node) => node === document.activeElement), true, 'the refusal takes the focus');

  await typeAndSave('Dana Reyes', 'wrong', 'n3w-passphrase');
  assert.equal(await alert.textContent(), 'That is not your current password.');
  assert.deepEqual(await values(), ['Dana Reyes', 'wrong', 'n3w-passphrase'], 'a refused password keeps both fields');

  // An action that throws lands in the same alert, with what was typed kept, instead of the error boundary.
  await typeAndSave('Dana Reyes', 'throw', 'n3w-passphrase');
  assert.equal(await alert.textContent(), 'The server is having a moment.');
  assert.deepEqual(await values(), ['Dana Reyes', 'throw', 'n3w-passphrase'], 'a thrown submit keeps what was typed');

  await typeAndSave('Dana Reyes', 'right', 'n3w-passphrase');
  assert.equal(await page.getByRole('status').textContent(), 'Saved.');
  assert.deepEqual(await values(), ['Dana', '', ''], 'a success still resets the form');

  // A second submit while the first is in flight, by the chord's own route, runs the action once.
  await open();
  await page.evaluate(() => { const form = document.querySelector('form'); form.requestSubmit(); });
  await page.locator('form[aria-busy]').waitFor();
  await page.evaluate(() => document.querySelector('form').requestSubmit());
  await settled();
  assert.equal(await page.evaluate(() => window.calls), 1, 'a submit while pending does nothing');

  // An onSubmit that prevents the default (a confirm gate) stops the submission.
  await open();
  await page.evaluate(() => { window.gate = true; document.querySelector('form').requestSubmit(); });
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => window.calls), 0, 'a prevented submit never reaches the action');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('G7: a refused or thrown ActionForm keeps what was typed and focuses the reason; a success resets; pending and a prevented submit hold.');
} finally {
  await browser.close();
}
