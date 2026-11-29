// The gate kit's shared half (the checks of what done means for
// a product): how a gate visits a route, how it names one in a message, and
// how it fails. Plain ES modules with no dependency of their own: a product's
// Playwright passes its `page`, so the kit uses whatever Playwright the
// product already has.

/** A gate's failure: its name and every problem it found, one per line. */
export class GateFailure extends Error {
  constructor(gate, problems) {
    super(`${gate}: ${problems.length} ${problems.length === 1 ? 'problem' : 'problems'}\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    this.name = 'GateFailure';
    this.gate = gate;
    this.problems = problems;
  }
}

/** Throws with the readable list when anything was found; otherwise returns what was checked. */
export function settle(gate, problems, checked) {
  if (problems.length) throw new GateFailure(gate, problems);
  return { gate, checked };
}

/** What the page is ready on: a den page title, else any heading. */
export const READY = '.fx-page-title, h1';

/** How long a gate waits for a page's arrival to settle before it reads the page anyway. */
export const SETTLE_MS = 3_000;

/**
 * Waits until the page is at rest: a den page arrives once, its head and then
 * each section rising into place (brand.md 6, "A page arrives once"), and a
 * frame measured mid-rise reads a title a few pixels lower on one screen than
 * on another that had already settled. A rise can start a frame or two after
 * the title is drawn (a client screen that mounts its head, or arms the
 * arrival on its first frame), so the page is given two frames, then every
 * finite animation still running is waited for, and again, until a look finds
 * none, for up to `SETTLE_MS`; a spinner's endless loop is never waited for.
 */
export async function atRest(page) {
  await page.evaluate(async (ms) => {
    const until = Date.now() + ms;
    const frame = () => new Promise((done) => requestAnimationFrame(() => done()));
    for (;;) {
      await frame();
      await frame();
      const running = document.getAnimations().filter((animation) => animation.playState === 'running' && animation.effect?.getComputedTiming().endTime !== Infinity);
      const left = until - Date.now();
      if (!running.length || left <= 0) return;
      await Promise.race([Promise.all(running.map((animation) => animation.finished.catch(() => null))), new Promise((done) => setTimeout(done, left))]);
    }
  }, SETTLE_MS);
}

/**
 * Opens a route on a fresh document, so a hash route never keeps the last
 * screen's state, and waits for its title, its fonts and its arrival to
 * settle (`atRest`). `ready` is the selector a product's screen is drawn on;
 * `open` replaces the opening (a product that signs in or seeds data first),
 * and the page is still read at rest after it.
 */
export async function visit(page, route, { ready = READY, open } = {}) {
  if (open) {
    await open(page, route);
    return atRest(page);
  }
  await page.goto('about:blank');
  await page.goto(route);
  await page.locator(ready).first().waitFor({ timeout: 15_000 });
  await page.evaluate(() => document.fonts?.ready);
  await atRest(page);
}

/** A route as a message names it: its path and hash, without the origin. */
export function named(route) {
  try {
    const url = new URL(route);
    return `${url.pathname === '/' ? '' : url.pathname}${url.search}${url.hash}` || '/';
  } catch {
    return route;
  }
}

/** Waits up to `ms` for any of the locators to be visible; returns the first that is, or null. */
export async function firstVisible(locators, ms = 2_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    for (const locator of locators) if (await locator.first().isVisible().catch(() => false)) return locator.first();
    await new Promise((done) => setTimeout(done, 50));
  }
  return null;
}

/**
 * What a press raised, if anything: a dialog, an alert dialog, or a dialog-role popover (a share card that lists who
 * sees it). The one on top: a confirm opened over another dialog renders after it (ConfirmProvider draws after its
 * children), so this is the last open modal in DOM order, else the last open dialog of any kind.
 */
export const dialogs = (page) => [
  page.locator('dialog:modal').last(),
  page.locator('dialog[open], [role="alertdialog"]:visible, [role="dialog"]:visible').last(),
];
