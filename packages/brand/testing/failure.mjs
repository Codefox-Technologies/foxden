// G7, a failure says what to do (its e2e half): a refused form keeps what was
// typed, says what is wrong where it went wrong, focuses the refusal, and
// never shows a code, a stack or "Something went wrong". The brand half is
// held already: ActionForm focuses the refusal and toastError says the
// reason in plain words (tests/toast-store.test.mjs).
import { named, settle, visit } from './gate.mjs';

/** What a member must never read as a failure. */
export const BARE_FAILURE = /something went wrong|an (?:unexpected|unknown) error|\bat [\w.<>]+ \(|\berror (?:code )?\d{3}\b|\b(?:4|5)\d\d (?:bad|internal|not found|forbidden)/i;
/** An exception's own name on screen ("TypeError"), matched by its case. */
export const ERROR_NAME = /\b(?:[A-Z][a-z]+)?Error\b(?=:)|\b(?:Type|Reference|Syntax|Range|Http|Fetch|Network|Abort)Error\b/;

/**
 * For every form on each route with a required field: fills the other text
 * fields, leaves the first required one empty, submits, and checks the
 * refusal. `forms` replaces discovery: `{ route, form, fill(page), submit? }`.
 * The form is read once it settles (see `settled`), or after `timeout` ms.
 */
export async function failureSaysWhatToDo(page, { routes = [], forms, ready, open, timeout = 10_000 } = {}) {
  const problems = [];
  let checked = 0;
  const cases = forms ?? await discover(page, routes, { ready, open });
  for (const item of cases) {
    checked++;
    await visit(page, item.route, { ready, open });
    const form = page.locator(item.form).first();
    const label = (await form.getAttribute('aria-label').catch(() => null)) ?? item.form;
    if (item.fill) await item.fill(page, form);
    else await form.evaluate((node) => {
      const fields = [...node.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([disabled]):not([readonly]), textarea:not([disabled]):not([readonly])')];
      const empty = fields.find((field) => field.required);
      for (const field of fields) {
        if (field === empty) { field.value = ''; continue; }
        if (!field.value && /^(?:text|search|email|url|tel|)$/.test(field.type)) field.value = field.type === 'email' ? 'dana@northwind.example' : field.type === 'url' ? 'https://northwind.example' : 'Quality check';
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    const kept = await form.evaluate((node) => [...node.querySelectorAll('input, textarea')].map((field) => field.value));
    const before = await form.evaluate(said);
    if (item.submit) await item.submit(page, form);
    else await form.evaluate((node) => node.requestSubmit());
    await settled(form, before, timeout);
    const after = await form.evaluate((node) => ({
      values: [...node.querySelectorAll('input, textarea')].map((field) => field.value),
      focus: document.activeElement && node.contains(document.activeElement) ? { invalid: document.activeElement.matches(':invalid, [aria-invalid="true"]'), message: document.activeElement.validationMessage ?? '' } : null,
      said: [...node.querySelectorAll('[role="alert"], .fx-field-error, [aria-invalid="true"]')].map((el) => (el.textContent ?? '').trim()).filter(Boolean).join(' '),
    }));
    const text = await page.evaluate(() => document.body.innerText);
    if (after.values.join('\u0000') !== kept.join('\u0000')) problems.push(`${named(item.route)}, ${label}: the refusal threw away what was typed`);
    if (!after.focus?.invalid && !after.said) problems.push(`${named(item.route)}, ${label}: a refused submit says nothing where it went wrong`);
    if (!after.focus) problems.push(`${named(item.route)}, ${label}: the refusal does not take the focus`);
    const bare = text.match(BARE_FAILURE) ?? text.match(ERROR_NAME);
    if (bare) problems.push(`${named(item.route)}, ${label}: a member reads "${bare[0]}"`);
  }
  return settle('G7 a failure says what to do', problems, checked);
}

/** What a form says where it went wrong: its alerts, notices, field errors and invalid fields. */
const said = (node) => [...node.querySelectorAll('[role="alert"], [role="status"], .fx-field-error, [aria-invalid="true"]')]
  .map((el) => `${el.getAttribute('aria-invalid') ?? ''}${(el.textContent ?? '').trim()}`).join('\u0000');

/**
 * Waits until the form is no longer busy (`aria-busy`, ActionForm's
 * `data-pending`) and has answered: what it says changed, or the focus is on
 * an invalid field inside it (the browser's own check). A slow refusal (a
 * password hash) is read when it lands; a form that never answers is read
 * when `timeout` runs out, and fails there.
 */
async function settled(form, before, timeout) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const now = await form.evaluate((node) => ({
      busy: node.matches('[aria-busy="true"], [data-pending]'),
      invalid: node.contains(document.activeElement) && document.activeElement.matches(':invalid, [aria-invalid="true"]'),
    }));
    if (!now.busy && (now.invalid || await form.evaluate(said) !== before)) return;
    await new Promise((done) => setTimeout(done, 50));
  }
}

async function discover(page, routes, { ready, open }) {
  const found = [];
  for (const route of routes) {
    await visit(page, route, { ready, open });
    const indexes = await page.locator('form').evaluateAll((nodes) => nodes.map((node, i) => node.querySelector('[required]:not([type=hidden]):not([disabled])') ? i : -1).filter((i) => i >= 0));
    for (const i of indexes) found.push({ route, form: `form >> nth=${i}` });
  }
  return found;
}
