import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitepress';
import llms from 'vitepress-plugin-llms';
import { APPS, SECTIONS } from './theme/sections.js';

// The portal's one map. A section is a folder; a page joins its section's menu by existing, and its front matter says
// where it sits (`order`) and what it is called (`title`). Nothing here lists pages by hand, so a page added or
// removed never leaves the menu stale. Pages for people outside the company set `menu: false`: they are linked from
// the emails and screens those people see, not browsed.
const SRC = fileURLToPath(new URL('../', import.meta.url));

/** The few front matter fields the menu needs, read without a YAML parser. */
function frontMatter(file) {
  const text = readFileSync(file, 'utf8');
  const block = text.match(/^---\n([\s\S]*?)\n---/);
  const fm = {};
  if (!block) return fm;
  for (const line of block[1].split('\n')) {
    const m = line.match(/^(\w+):\s*(.*)$/);
    if (m) fm[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return fm;
}

const isDir = (p) => statSync(p).isDirectory();
const pageLink = (rel) => '/' + rel.replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '');

/** One folder as menu items: its pages by `order`, then its sub-folders as groups (their index.md names them). */
function items(dir) {
  const abs = join(SRC, dir);
  const entries = readdirSync(abs).sort();
  const pages = entries
    .filter((f) => f.endsWith('.md') && f !== 'index.md')
    .map((f) => ({ f, fm: frontMatter(join(abs, f)) }))
    .filter(({ fm }) => fm.menu !== 'false')
    .map(({ f, fm }) => ({ text: fm.title || f, link: pageLink(`${dir}/${f}`), order: Number(fm.order ?? 100) }));
  const groups = entries
    .filter((f) => isDir(join(abs, f)) && !f.startsWith('.'))
    .map((f) => {
      const index = join(abs, f, 'index.md');
      const fm = (() => { try { return frontMatter(index); } catch { return {}; } })();
      const inner = items(`${dir}/${f}`);
      let link;
      try { statSync(index); link = pageLink(`${dir}/${f}/index.md`); } catch { link = undefined; }
      // An app's group carries the app's mark, so the Apps menu reads at a glance.
      const app = dir === 'apps' && APPS.find((a) => a.dir === f);
      const text = app ? `<img class="sb-mark" src="/apps/${app.dir}.svg" alt="">${fm.title || f}` : fm.title || f;
      return { text, link, items: inner, collapsed: true, order: Number(fm.order ?? 100) };
    })
    .filter((g) => g.link || g.items.length > 0);
  return [...pages, ...groups].sort((a, b) => a.order - b.order || a.text.replace(/<[^>]+>/g, '').localeCompare(b.text.replace(/<[^>]+>/g, ''))).map(({ order, ...rest }) => rest);
}

function sectionExists(dir) {
  try { return isDir(join(SRC, dir)); } catch { return false; }
}

/**
 * Search ranks each section by its own words, so a short troubleshooting entry ("No backup yet") or a long reference
 * table could rank above the page about the thing (Back up and restore). This ranks troubleshooting, an entry quoting
 * an error, and reference lower, and lifts a page's other sections twice for the words in its `keywords`: the ones a
 * reader searches for that its title does not hold. VitePress sends the function to the browser as its source, so
 * the facts are written into it.
 */
function searchBoost() {
  const facts = { low: [], ref: [], keywords: {} };
  (function walk(dir) {
    for (const f of readdirSync(join(SRC, dir)).sort()) {
      const rel = dir ? `${dir}/${f}` : f;
      if (['node_modules', 'scripts', 'public'].includes(f) || f.startsWith('.')) continue;
      if (isDir(join(SRC, rel))) { walk(rel); continue; }
      if (!f.endsWith('.md')) continue;
      const fm = frontMatter(join(SRC, rel));
      const link = pageLink(rel);
      if (fm.type === 'troubleshooting') facts.low.push(link);
      if (fm.type === 'reference') facts.ref.push(link);
      if (fm.keywords) facts.keywords[link] = fm.keywords.split(',').map((k) => k.trim().toLowerCase()).filter(Boolean);
    }
  })('');
  return new Function('id', 'term', 'stored', `
    const facts = ${JSON.stringify(facts)};
    const page = id.split('#')[0];
    let boost = facts.low.includes(page) ? 0.6 : facts.ref.includes(page) ? 0.8 : 1;
    if (/^["“]/.test(stored.title || '') || (stored.titles || []).includes('Troubleshooting')) boost *= 0.5;
    else if (term && (facts.keywords[page] || []).some((k) => term.startsWith(k))) boost *= 2;
    return boost;
  `);
}

const live = SECTIONS.filter((s) => sectionExists(s.dir));
// One sidebar per section: the tabs under the top bar choose the section, and its sidebar lists its pages. The text
// sorts by `order` and title, so an app's mark (an <img> before its title) is left out of the sort.
const sidebar = Object.fromEntries(
  live.map((s) => {
    let index;
    try { statSync(join(SRC, s.dir, 'index.md')); index = `/${s.dir}/`; } catch { index = undefined; }
    return [`/${s.dir}/`, [{ text: s.text, link: index, items: items(s.dir) }]];
  }),
);

export default defineConfig({
  title: 'Foxden Docs',
  titleTemplate: ':title | Foxden Docs',
  description: 'How to use, run, connect and contribute to Foxden, the open-source business suite you host yourself.',
  lang: 'en',
  cleanUrls: true,
  lastUpdated: true,
  // The Apps menu draws each app's mark as an <img> in the sidebar text, and vitepress-plugin-llms copies that text into
  // llms.txt's headings. An agent reading the file gets the plain name.
  buildEnd({ outDir }) {
    for (const name of ['llms.txt', 'llms-full.txt']) {
      const file = join(outDir, name);
      if (existsSync(file)) writeFileSync(file, readFileSync(file, 'utf8').replace(/<img\b[^>]*>/g, ''));
    }
  },
  srcExclude: ['node_modules/**', 'scripts/**', 'README.md'],
  head: [
    ['link', { rel: 'icon', href: '/foxden.svg' }],
    ['meta', { name: 'theme-color', content: '#15130e' }],
  ],
  vite: {
    plugins: [llms({ domain: 'https://docs.codefox.ai' })],
    // Foxden's own top bar in place of VitePress's (theme/NavBar.vue); search and the theme switch stay VitePress's.
    resolve: {
      alias: [{ find: /^.*\/VPNavBar\.vue$/, replacement: fileURLToPath(new URL('./theme/NavBar.vue', import.meta.url)) }],
    },
  },
  markdown: {
    // Inline code is shown as written: Corsac's text tags (`{{Signature;role=Buyer}}`) and template placeholders
    // would otherwise be read as Vue expressions. Fenced blocks are already left alone.
    config(md) {
      const inline = md.renderer.rules.code_inline;
      md.renderer.rules.code_inline = (...args) => inline(...args).replace(/^<code/, '<code v-pre');
    },
  },
  themeConfig: {
    logo: '/foxden.svg',
    siteTitle: 'Foxden',
    // The sections, for the phone's menu; on a wide screen the tabs under the top bar show them instead.
    nav: live.filter((s) => s.dir !== 'releases').map((s) => ({ text: s.text, link: `/${s.dir}/`, activeMatch: `^/${s.dir}/` })),
    sidebar,
    search: { provider: 'local', options: { miniSearch: { searchOptions: { boostDocument: searchBoost() } } } },
    outline: { level: [2, 3], label: 'On this page' },
    editLink: { pattern: 'https://github.com/Codefox-Technologies/foxden/edit/main/docs/portal/:path', text: 'Edit this page' },
    lastUpdated: { text: 'Last updated' },
    docFooter: { prev: 'Previous', next: 'Next' },
    footer: { message: 'Foxden is open source under Apache-2.0.', copyright: 'Foxden by Codefox' },
  },
});
