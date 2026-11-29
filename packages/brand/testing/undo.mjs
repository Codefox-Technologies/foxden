// G1, undo or name it (its e2e half): pressing a destructive control either
// ends in the shared toast with an Undo action, or opens a confirm whose
// message names what it discards (canon 10). The brand half is
// tests/quality-gates.test.mjs: no danger confirm without a message.
import { dialogs, firstVisible, named, settle, visit } from './gate.mjs';

/** The destructive words a control's name starts with, when a product does not list its controls. */
export const DESTRUCTIVE = /^(?:delete|remove|void|archive|discard|revoke|deactivate|disconnect|erase|move to trash|clear all)\b/i;

/**
 * `controls`: `{ route, control, object?, before? }`, where `control` is a
 * Playwright selector, `object` the name the confirm must carry, and `before`
 * opens what the control sits in (a row's menu). Without `controls`, every
 * visible button or menu item whose name starts with a destructive word, and
 * every `.fx-btn-danger`, on each of `routes`. Each confirm is cancelled and
 * each Undo pressed, so nothing is left removed.
 */
export async function undoOrNameIt(page, { routes = [], controls, ready, open } = {}) {
  const problems = [];
  const list = controls ?? await discover(page, routes, { ready, open });
  for (const item of list) {
    await visit(page, item.route, { ready, open });
    if (item.before) await item.before(page);
    const control = page.locator(item.control).first();
    const name = item.name ?? ((await control.getAttribute('aria-label').catch(() => null)) ?? (await control.innerText().catch(() => item.control))).trim();
    if (!(await control.isVisible().catch(() => false))) { problems.push(`${named(item.route)}: "${name}" is not on the screen to press`); continue; }
    await control.click();
    const undo = page.locator('.fx-toast').getByRole('button', { name: /^undo\b/i });
    const answer = await firstVisible([undo, ...dialogs(page)], 2_000);
    if (!answer) { problems.push(`${named(item.route)}: "${name}" offered no Undo and asked nothing first`); continue; }
    if (await undo.first().isVisible().catch(() => false)) { await undo.first().click(); continue; }
    const message = ((await answer.locator('.fx-dialog-message, [id][class*="description"], p').first().innerText().catch(() => '')) ?? '').trim();
    const text = ((await answer.innerText().catch(() => '')) ?? '').trim();
    if (!message) problems.push(`${named(item.route)}: "${name}" asks without saying what it discards`);
    else if (item.object && !text.includes(item.object)) problems.push(`${named(item.route)}: "${name}" asks without naming "${item.object}"`);
    await page.keyboard.press('Escape');
  }
  return settle('G1 undo or name it', problems, list.length);
}

async function discover(page, routes, { ready, open }) {
  const found = [];
  for (const route of routes) {
    await visit(page, route, { ready, open });
    const names = await page.locator('button:visible, [role="menuitem"]:visible').evaluateAll((nodes, source) => {
      const destructive = new RegExp(source, 'i');
      // A trigger that opens a menu ("Archive or delete") is not the action; its items are.
      return nodes.filter((node) => !node.hasAttribute('aria-haspopup') && !node.hasAttribute('aria-expanded'))
        .map((node) => ({ label: (node.getAttribute('aria-label') ?? node.textContent ?? '').trim().replace(/\s+/g, ' '), danger: node.classList.contains('fx-btn-danger') }))
        .filter(({ label, danger }) => destructive.test(label) || danger).map(({ label }) => label);
    }, DESTRUCTIVE.source);
    for (const name of new Set(names)) found.push({ route, name, control: `:is(button, [role="menuitem"]):visible:text-is("${name.replace(/"/g, '\\"')}"), :is(button, [role="menuitem"])[aria-label="${name.replace(/"/g, '\\"')}"]:visible` });
  }
  return found;
}
