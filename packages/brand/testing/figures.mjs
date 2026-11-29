// G8, figures lead somewhere: an overview tile opens the list it counts
// (canon 4.5), and a filter figure applies its filter and clears it again
// (canon 7.1). A plain figure in a collection's band may stay plain; a tile
// on an overview may not.
import { named, settle, visit } from './gate.mjs';

export const FIGURE_SELECTORS = {
  tile: '.fx-tiles .fx-figure',
  filter: ':is(button.fx-figure[aria-pressed], a.fx-figure[data-filter])',
  name: '.fx-figure-name',
};

export async function figuresLeadSomewhere(page, { routes, selectors = {}, ready, open } = {}) {
  const pick = { ...FIGURE_SELECTORS, ...selectors };
  const problems = [];
  let checked = 0;
  for (const route of routes) {
    await visit(page, route, { ready, open });
    const tiles = await page.locator(pick.tile).evaluateAll((nodes, name) => nodes.map((node) => ({
      name: (node.querySelector(name)?.textContent ?? node.textContent ?? '').trim().replace(/\s+/g, ' '),
      leads: (node.tagName === 'A' && node.hasAttribute('href')) || node.tagName === 'BUTTON',
    })), pick.name);
    for (const tile of tiles) {
      checked++;
      if (!tile.leads) problems.push(`${named(route)}: the tile "${tile.name}" is not a link to the list it counts`);
    }
    const filters = page.locator(pick.filter);
    for (let i = 0, n = await filters.count(); i < n; i++) {
      checked++;
      const figure = filters.nth(i);
      const name = ((await figure.locator(pick.name).first().textContent().catch(() => '')) ?? '').trim().replace(/\s+/g, ' ');
      const state = () => figure.evaluate((node) => node.getAttribute('aria-pressed') ?? node.getAttribute('aria-current') ?? 'false');
      const before = await state();
      await figure.click();
      await page.waitForTimeout(100);
      const pressed = await state();
      if (pressed === before) { problems.push(`${named(route)}: pressing the figure "${name}" changes nothing`); continue; }
      await page.locator(pick.filter).nth(i).click();
      await page.waitForTimeout(100);
      if ((await page.locator(pick.filter).nth(i).evaluate((node) => node.getAttribute('aria-pressed') ?? node.getAttribute('aria-current') ?? 'false')) !== before)
        problems.push(`${named(route)}: pressing the figure "${name}" again does not clear its filter`);
    }
  }
  return settle('G8 figures lead somewhere', problems, checked);
}
