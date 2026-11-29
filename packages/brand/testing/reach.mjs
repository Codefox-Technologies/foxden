// G9, everything within reach: Ctrl K finds every page the rail lists and
// every thing a capped group hides (canon 4.2). `thingsGroup` hands the hidden
// things to the palette; this proves the palette answers for them.
import { named, settle, visit } from './gate.mjs';

export const REACH_SELECTORS = { rail: '.fx-rail-nav', railLink: '.fx-rail-link .fx-rail-label', option: '[role="option"]', input: 'dialog[open] input[role="combobox"], [role="dialog"] input[role="combobox"]' };

/**
 * On `route`, opens the palette for each name and finds an option carrying
 * it. `names` are the things to reach (the ones a capped group leaves out);
 * without them, every row the rail draws is checked instead.
 */
export async function everythingWithinReach(page, { route, names, selectors = {}, ready, open } = {}) {
  const pick = { ...REACH_SELECTORS, ...selectors };
  const problems = [];
  await visit(page, route, { ready, open });
  const wanted = names ?? [...new Set(await page.locator(`${pick.rail} ${pick.railLink}`).allInnerTexts())].map((text) => text.trim()).filter(Boolean);
  const input = page.locator(`${pick.input} >> visible=true`).first();
  const opened = () => input.waitFor({ state: 'visible', timeout: 2_000 }).then(() => true, () => false);
  for (const name of wanted) {
    await page.keyboard.press('ControlOrMeta+k');
    if (!(await opened())) { problems.push(`${named(route)}: Ctrl K opens no palette`); break; }
    await input.fill(name);
    const found = await page.locator(pick.option).filter({ hasText: name }).first().waitFor({ state: 'visible', timeout: 1_500 }).then(() => true, () => false);
    if (!found) problems.push(`${named(route)}: Ctrl K does not find "${name}"`);
    await page.keyboard.press('Escape');
    // The palette leaves on its own clock; the next Ctrl K waits until it has gone.
    await page.waitForFunction((selector) => ![...document.querySelectorAll(selector)].some((node) => node.checkVisibility?.() ?? node.offsetParent !== null), pick.input, { timeout: 2_000 }).catch(() => {});
    await page.waitForTimeout(150);
  }
  return settle('G9 everything within reach', problems, wanted.length);
}
