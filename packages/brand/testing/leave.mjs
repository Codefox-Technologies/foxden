// G6, warn before it leaves: anything that sends material outside the
// organisation, or into another party's space or room, warns first and names
// who will be able to see it. A send screen that already names its
// recipients is the warning. The gate presses the control, finds the warning
// before any write, and cancels it.
import { dialogs, firstVisible, named, settle, visit } from './gate.mjs';

/** The words a sending control's name starts with, when a product does not list its controls. */
export const SENDING = /^(?:share|send|publish|invite|add to (?:a )?room|move to (?:another|a client))\b/i;

/**
 * `controls`: `{ route, control, audience?, before? }`; `audience` is a name
 * the warning must carry ("Apex Rigging", "people outside Northwind").
 * Without `controls`, every visible button whose name starts with a sending
 * word on each of `routes`.
 */
export async function warnBeforeItLeaves(page, { routes = [], controls, ready, open } = {}) {
  const problems = [];
  const list = controls ?? await discover(page, routes, { ready, open });
  for (const item of list) {
    await visit(page, item.route, { ready, open });
    if (item.before) await item.before(page);
    const writes = [];
    const listen = (request) => { if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(`${request.method()} ${request.url()}`); };
    page.on('request', listen);
    const control = page.locator(item.control).first();
    const name = item.name ?? ((await control.innerText().catch(() => item.control)) ?? '').trim();
    if (!(await control.click({ timeout: 5_000 }).then(() => true, () => false))) { page.off('request', listen); problems.push(`${named(item.route)}: "${name}" could not be pressed`); continue; }
    const warning = await firstVisible(dialogs(page), 2_000);
    page.off('request', listen);
    if (writes.length) problems.push(`${named(item.route)}: "${name}" wrote before it warned (${writes[0]})`);
    if (!warning) { problems.push(`${named(item.route)}: "${name}" sent with no warning`); continue; }
    const text = ((await warning.innerText().catch(() => '')) ?? '').trim();
    if (item.audience && !text.includes(item.audience)) problems.push(`${named(item.route)}: "${name}" warns without naming who will see it ("${item.audience}")`);
    await page.keyboard.press('Escape');
  }
  return settle('G6 warn before it leaves', problems, list.length);
}

async function discover(page, routes, { ready, open }) {
  const found = [];
  for (const route of routes) {
    await visit(page, route, { ready, open });
    const names = await page.locator('main button:visible').evaluateAll((nodes, source) => nodes
      .map((node) => (node.textContent ?? '').trim().replace(/\s+/g, ' '))
      .filter((label) => new RegExp(source, 'i').test(label)), SENDING.source);
    for (const name of new Set(names)) found.push({ route, name, control: `main button:visible >> text=/^\\s*${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\s*$/` });
  }
  return found;
}
