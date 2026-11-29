// G3, Help says what it shows: every screen's Help (canon 7.8) opens on a
// "what this page shows" that is there, and is the screen's own: no two
// screens share one. Whether it is true is the eye's; that it exists and
// differs is a test's.
import { named, settle, visit } from './gate.mjs';

/** Help's trigger answers `?` (react/Help.tsx); its page text is `.fx-help-page`. */
export const HELP_SELECTORS = { trigger: 'button[aria-keyshortcuts="?"]', about: '.fx-help-page' };

export async function helpSaysWhatItShows(page, { routes, selectors = {}, ready, open } = {}) {
  const pick = { ...HELP_SELECTORS, ...selectors };
  const problems = [];
  const said = new Map();
  for (const route of routes) {
    await visit(page, route, { ready, open });
    // The visible one: a product may draw Help twice, in the top bar from 900px and in the phone's drawer below it,
    // and the hidden copy can come first in the document.
    const trigger = page.locator(`${pick.trigger} >> visible=true`).first();
    if (!(await trigger.isVisible().catch(() => false))) {
      problems.push(`${named(route)}: no Help ("?") in the top bar`);
      continue;
    }
    await trigger.click();
    const about = page.locator(`${pick.about} >> visible=true`).first();
    const text = (await about.waitFor({ state: 'visible', timeout: 2_000 }).then(() => true, () => false)) ? (await about.innerText()).trim().replace(/\s+/g, ' ') : '';
    await page.keyboard.press('Escape');
    if (!text) {
      problems.push(`${named(route)}: Help opens without saying what this page shows`);
      continue;
    }
    said.set(text, [...(said.get(text) ?? []), route]);
  }
  for (const [text, where] of said) if (where.length > 1) problems.push(`${where.map(named).join(', ')}: one Help text for ${where.length} screens ("${text.slice(0, 80)}${text.length > 80 ? '…' : ''}")`);
  return settle('G3 Help says what it shows', problems, routes.length);
}
