/** G7's gate kit waits for a refused form to settle (testing/failure.mjs). It read the form 250ms after submitting, so a
 * refusal slower than that (a password hash checked on the server) read as a form that says nothing and keeps no focus.
 * Here a form refuses after 600ms and passes; one that never answers still fails once the wait runs out.
 * Run with PLAYWRIGHT_MODULE pointing to Playwright; CHROMIUM_EXECUTABLE optionally selects an installed browser.
 * No server and no build: each route is a page the test writes.
 */
import assert from 'node:assert/strict';
import { failureSaysWhatToDo, GateFailure } from '../testing/index.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
const page = await browser.newPage();

/** A sign-in form (its script in a block: a second setContent shares the realm) that is busy for `ms`, then refuses where it went wrong and takes the focus; `ms` null never answers. */
const screen = (ms) => `<!doctype html><title>t</title><h1>Sign in</h1>
  <form novalidate aria-label="Sign in">
    <input name="email" type="email" aria-label="Email" required>
    <input name="password" type="password" aria-label="Password">
    <p role="alert" tabindex="-1"></p>
    <button>Sign in</button>
  </form>
  <script>
    {
    const form = document.querySelector('form');
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      form.setAttribute('aria-busy', 'true');
      if (${ms} === null) return;
      setTimeout(() => {
        form.removeAttribute('aria-busy');
        const alert = form.querySelector('[role="alert"]');
        alert.textContent = 'Enter the email you were invited with.';
        alert.focus();
      }, ${ms});
    });
    }
  </script>`;
const open = (ms) => async (p) => p.setContent(screen(ms));

try {
  const done = await failureSaysWhatToDo(page, { routes: ['/sign-in'], open: open(600) });
  assert.deepEqual(done, { gate: 'G7 a failure says what to do', checked: 1 });

  // A form that never settles still fails, once the wait runs out.
  await assert.rejects(failureSaysWhatToDo(page, { routes: ['/sign-in'], open: open(null), timeout: 1_000 }),
    (error) => error instanceof GateFailure && /says nothing where it went wrong/.test(error.message));
  console.log('G7 kit: a slow refusal is read once the form settles, and a silent form still fails.');
} finally {
  await browser.close();
}
