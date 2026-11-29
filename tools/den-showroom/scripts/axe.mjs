/** axe-core for the showroom's browser scripts, loaded by path the way they load
 * Playwright: AXE_CORE=/absolute/path/axe.min.js, else the showroom's own
 * devDependency (installed by `npm ci`). Nothing here installs anything. */
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

/** WCAG 2.2 A and AA, the floor the canon holds (AA is the one hard floor). Best practice is reported, never failed. */
export const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

export function axePath() {
  if (process.env.AXE_CORE) return process.env.AXE_CORE;
  try { return createRequire(new URL('../package.json', import.meta.url)).resolve('axe-core/axe.min.js'); }
  catch { throw new Error('axe-core is not installed: run npm ci in tools/den-showroom, or set AXE_CORE to an axe.min.js.'); }
}

let source;
/** Run axe on the page (or within `include`, a CSS selector) and return WCAG violations and best-practice findings separately. */
export async function axe(page, { include, exclude = [] } = {}) {
  source ??= await readFile(axePath(), 'utf8');
  if (!(await page.evaluate(() => 'axe' in window))) await page.addScriptTag({ content: source });
  return page.evaluate(async ({ include, exclude, wcag }) => {
    const context = include ? { include: [include], exclude: exclude.map(selector => [selector]) } : { exclude: exclude.map(selector => [selector]) };
    const result = await window.axe.run(context, { runOnly: { type: 'tag', values: [...wcag, 'best-practice'] }, resultTypes: ['violations'] });
    const shape = violation => ({ id: violation.id, impact: violation.impact, help: violation.help, wcag: violation.tags.some(tag => wcag.includes(tag)), targets: violation.nodes.map(node => node.target.join(' ')) });
    const all = result.violations.map(shape);
    return { violations: all.filter(item => item.wcag), advice: all.filter(item => !item.wcag) };
  }, { include, exclude, wcag: WCAG });
}

/** One line per finding, for an assertion message or a log. */
export const describe = findings => findings.map(item => `${item.id} (${item.impact}, ${item.targets.length}): ${item.help}; ${item.targets.slice(0, 3).join(' | ')}`).join('\n');
