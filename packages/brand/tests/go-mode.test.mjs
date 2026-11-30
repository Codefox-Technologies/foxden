// packages/brand/tests/go-mode.test.mjs
//
// The "go to" keys (owner): the letters worked only as G then a
// letter, while the rail drew the letter alone, so nobody found them. Now `g`
// arms go mode (keys.ts goStep), the rail's tooltip says the whole chord and
// Help lists the same, and under v9 the letters show only while go mode is
// armed. Four kinds of check:
//
// 1. Go mode, headless: arm, a letter navigates, Escape and the gap disarm,
//    a field, a menu or a modal never arms.
// 2. The tooltip names the chord from the letters goToLetters gave, the ones
//    the sheet and Help list, rendered on the server through the showroom's
//    Vite (as tests/locale-words-render.test.mjs does).
// 3. The class contract and the look's scope: every class the go keys write
//    is defined, every rule for them is v9's, and the letters rest hidden.
// 4. Rail sections: a product's own block placed among the groups, inside
//    the nav, with a capped group of things after it, or drawn inside it
//    (`rows`) under the product's own heading.
//
// Run without a listening server or child test workers (npm test does):
// node --test --test-isolation=none packages/brand/tests/go-mode.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer as httpServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { goCaps, goStep, goToLetters, isArmed, KEY_GAP_MS } from '../react/keys.ts';
import { PALETTE_MESSAGES } from '../react/messages/palette.ts';
import { everywhere, goTitle } from '../react/shortcuts.ts';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const body = { tagName: 'BODY', closest: () => null };
const key = (k, extra = {}) => ({ key: k, metaKey: false, ctrlKey: false, altKey: false, target: body, ...extra });
const TABLE = { h: '/', r: '/graph', o: '/rooms', s: '/settings' };
const press = (mode, k, now, extra = {}, options = {}) => goStep(mode, key(k, extra), TABLE, { now, ...options });

test('g arms go mode, and a letter within the gap goes there and disarms', () => {
  const armed = press(null, 'g', 1000);
  assert.deepEqual(armed, { mode: { armedAt: 1000 }, to: null, handled: false }, 'g is left for anything else that listens');
  assert.ok(isArmed(armed.mode, 1000 + KEY_GAP_MS - 1));
  const jump = press(armed.mode, 'h', 1000 + KEY_GAP_MS - 1);
  assert.deepEqual(jump, { mode: null, to: '/', handled: true });
  assert.deepEqual(press(null, 'h', 1000), { mode: null, to: null, handled: false }, 'a letter alone does nothing');
});

test('the letter is taken in either case, and G arms like g', () => {
  assert.equal(press({ armedAt: 0 }, 'S', 10, { shiftKey: true }).to, '/settings');
  assert.deepEqual(press(null, 'G', 0, { shiftKey: true }).mode, { armedAt: 0 });
  const shifted = { armedAt: 0 };
  assert.equal(press(shifted, 'Shift', 5, { shiftKey: true }).mode, shifted, 'a lone Shift on the way to a capital keeps it armed');
});

test('Escape, any other key and the gap disarm, and none of them is swallowed', () => {
  const mode = { armedAt: 0 };
  assert.deepEqual(press(mode, 'Escape', 10), { mode: null, to: null, handled: false }, 'Escape still closes what it closes (G11)');
  assert.deepEqual(press(mode, 'x', 10), { mode: null, to: null, handled: false });
  assert.equal(isArmed(mode, KEY_GAP_MS), false);
  assert.deepEqual(press(mode, 'h', KEY_GAP_MS), { mode: null, to: null, handled: false }, 'too late, nothing happens');
  assert.equal(KEY_GAP_MS, 2000);
});

test('a held g does not re-arm, and g again starts the gap over', () => {
  const mode = { armedAt: 0 };
  assert.equal(press(mode, 'g', 900, { repeat: true }).mode, mode);
  assert.deepEqual(press(mode, 'g', 900).mode, { armedAt: 900 });
});

test('a field, a menu, a modifier or a modal never arms, and a modal disarms', () => {
  for (const target of [{ tagName: 'INPUT', type: 'text' }, { tagName: 'TEXTAREA' }, { tagName: 'SELECT' }, { isContentEditable: true }]) {
    assert.equal(press(null, 'g', 0, { target }).mode, null, JSON.stringify(target));
  }
  const inMenu = { tagName: 'BUTTON', closest: (s) => (s.includes('[role="menu"]') ? {} : null) };
  assert.equal(press(null, 'g', 0, { target: inMenu }).mode, null);
  for (const mod of ['metaKey', 'ctrlKey', 'altKey']) assert.equal(press(null, 'g', 0, { [mod]: true }).mode, null, mod);
  assert.equal(press(null, 'g', 0, { isComposing: true }).mode, null, 'mid-IME');
  assert.equal(press(null, 'g', 0, {}, { modal: true }).mode, null);
  assert.deepEqual(press({ armedAt: 0 }, 'h', 10, {}, { modal: true }), { mode: null, to: null, handled: false });
  assert.deepEqual(press({ armedAt: 0 }, 'h', 10, { target: { tagName: 'INPUT', type: 'search' } }), { mode: null, to: null, handled: false }, 'typing h in a field after g types h');
});

const ROWS = [{ href: '/', label: 'Home' }, { href: '/graph', label: 'Graph' }, { href: '/rooms', label: 'Rooms', key: 'o' }, { href: '/settings', label: 'Settings' }];

test('the tooltip names the whole chord, from the letter goToLetters gave', () => {
  const letters = goToLetters(ROWS);
  // A claimed letter is placed first, so the map (and the sheet) lists Rooms first.
  assert.deepEqual([...letters].map(([letter, row]) => goTitle(row.label, letter)), ['Rooms (G then O)', 'Home (G then H)', 'Graph (G then R)', 'Settings (G then S)']);
  assert.deepEqual(goCaps('h'), ['G', 'H']);
  // The sheet (and Help, which reads it) lists the same letters for the same pages.
  const jumps = everywhere(letters, { mac: false }).rows.filter((row) => row.sequence);
  assert.deepEqual(jumps.map((row) => goTitle(row.label.replace(/^Go to /, ''), row.keys[1])), [...letters].map(([letter, row]) => goTitle(row.label, letter)));
  assert.equal(goTitle('Accueil', 'h', { goChord: (page, first, second) => `${page} (${first} puis ${second})` }), 'Accueil (G puis H)');
});

const root = fileURLToPath(new URL('../../../tools/den-showroom/', import.meta.url));
const require = createRequire(`${root}package.json`);
const { createElement: h } = require('react');
const { renderToStaticMarkup: render } = require('react-dom/server');
const { createServer } = await import(require.resolve('vite'));
const brand = { href: '/', name: 'Vulpes Library', lockup: h('b', null, 'V'), mark: h('b', null, 'V'), topbarMark: h('b', null, 'V') };
const attrs = (html, tag) => [...html.matchAll(new RegExp(`<${tag}\\b[^>]*>`, 'g'))].map((m) => m[0]);

test('rendered: rows, tooltips and Help agree, and sections sit in the nav in order', async (t) => {
  const transport = httpServer();
  const server = await createServer({ root, configFile: `${root}vite.config.ts`, configLoader: 'runner', cacheDir: '/tmp/den-kit-go-vite-tests', optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: { server: transport }, watch: null }, appType: 'custom', logLevel: 'error' });
  t.after(() => server.close());
  const { Rail } = await server.ssrLoadModule('@brand/react/Rail.tsx');
  const { Help } = await server.ssrLoadModule('@brand/react/Help.tsx');
  const { SuiteKeys } = await server.ssrLoadModule('@brand/react/CommandPalette.tsx');
  const { thingsGroup } = await server.ssrLoadModule('@brand/react/Things.tsx');
  const rows = ROWS.map((row) => ({ ...row, icon: h('i'), active: row.href === '/' }));

  await t.test('each row says its chord on hover, and the cap shows its letter', () => {
    const html = render(h(Rail, { label: 'Primary', brand, groups: [{ items: rows }], storageKey: 'go:rail', goKeys: true }));
    const links = attrs(html, 'a').filter((a) => a.includes('fx-rail-link'));
    // The rail and the drawer each draw every row.
    assert.equal(links.length, rows.length * 2);
    const titles = links.slice(0, rows.length).map((a) => a.match(/title="([^"]*)"/)?.[1]);
    assert.deepEqual(titles, ['Home (G then H)', 'Graph (G then R)', 'Rooms (G then O)', 'Settings (G then S)']);
    assert.deepEqual(links.slice(0, rows.length).map((a) => a.match(/aria-keyshortcuts="([^"]*)"/)?.[1]), ['g h', 'g r', 'g o', 'g s']);
    assert.deepEqual([...html.matchAll(/<kbd class="fx-rail-key" aria-hidden="true">([^<]*)<\/kbd>/g)].slice(0, 4).map((m) => m[1]), ['H', 'R', 'O', 'S']);
  });

  await t.test('without goKeys a row has no title until the rail collapses, as before', () => {
    const html = render(h(Rail, { label: 'Primary', brand, groups: [{ items: rows }], storageKey: 'go:rail' }));
    assert.doesNotMatch(html, /fx-rail-key|aria-keyshortcuts="g |title="Home/);
  });

  await t.test('Help lists each page with the same chord', () => {
    const html = render(h(Help, { about: h('p', null, 'Home'), shortcuts: [everywhere(goToLetters(rows), { mac: false })], docs: null, open: true }));
    const go = html.slice(html.indexOf('class="fx-help-go"'));
    assert.match(go, /^class="fx-help-go">Go to<\/h3>/);
    const listed = [...go.matchAll(/<dt>([^<]*)<\/dt><dd><span><kbd class="fx-kbd">G<\/kbd><\/span><span><span>then <\/span><kbd class="fx-kbd">([A-Z])<\/kbd><\/span><\/dd>/g)].map((m) => goTitle(m[1], m[2]));
    assert.deepEqual(listed, [...goToLetters(rows)].map(([letter, row]) => goTitle(row.label, letter)));
    assert.equal(listed.length, rows.length);
  });

  await t.test('Help opens the public docs unless the product sets its own, and false draws no docs line', () => {
    const docsLine = (docs) => render(h(Help, { about: h('p', null, 'Home'), shortcuts: [], docs, open: true })).match(/<p class="fx-help-docs">.*?<\/p>/)?.[0] ?? null;
    const link = (href) => `<p class="fx-help-docs"><a href="${href}" target="_blank" rel="noreferrer">Read the docs</a></p>`;
    assert.equal(docsLine(null), link('https://docs.codefox.ai/'));
    assert.equal(docsLine(undefined), link('https://docs.codefox.ai/'));
    assert.equal(docsLine('https://docs.example/'), link('https://docs.example/'));
    assert.equal(docsLine(false), null);
  });

  await t.test('at rest SuiteKeys draws no hint, so its markup is what it was', () => {
    assert.doesNotMatch(render(h(SuiteKeys, { destinations: rows, navigate: () => {} })), /fx-go-hint|data-fx-go/);
  });

  await t.test('a section sits among the groups inside the nav, and a capped group follows it', () => {
    const clients = thingsGroup({ label: 'Clients', plural: 'clients', things: ['Fieldmed', 'Larkspur'].map((label) => ({ href: `/s/${label.toLowerCase()}`, label, party: 'company' })), pinned: [], recent: [], allHref: '/clients' });
    const seen = [];
    const groups = [{ items: rows }, { id: 'spaces', section: (state) => (seen.push(state.collapsed), h('div', { className: 'lib-tree' }, 'Spaces tree')) }, clients.group];
    const html = render(h(Rail, { label: 'Primary', brand, groups, storageKey: 'go:rail', goKeys: true }));
    const nav = html.slice(html.indexOf('<nav class="fx-rail-nav"'), html.indexOf('</nav>'));
    const [settings, tree, larkspur] = ['>Settings<', 'Spaces tree', '>Larkspur<'].map((text) => nav.indexOf(text));
    assert.ok(settings > 0 && tree > settings && larkspur > tree, 'rows, then the section, then the things, all in the nav');
    assert.match(nav, /<div class="fx-rail-group" data-rail-section=""><div class="lib-tree">Spaces tree<\/div><\/div>/);
    assert.deepEqual(seen, [false, false], 'the rail and the drawer each draw it, handed the slot state');
    assert.doesNotMatch(nav.slice(tree), /fx-rail-key|aria-keyshortcuts/, 'a capped group of things takes no letter');
    assert.equal(render(h(Rail, { label: 'Primary', brand, groups: [{ items: rows }, clients.group], storageKey: 'go:rail', goKeys: true })), html.replace(/<div class="fx-rail-group" data-rail-section=""><div class="lib-tree">Spaces tree<\/div><\/div>/g, ''), 'the section adds itself and nothing else');
  });

  await t.test("a section draws a group's rows in the rail's own markup, under its own heading", () => {
    const clients = thingsGroup({ label: 'Clients', plural: 'clients', things: ['Fieldmed', 'Larkspur'].map((label) => ({ href: `/s/${label.toLowerCase()}`, label, party: 'company' })), pinned: [], recent: [], current: '/s/larkspur', allHref: '/clients' });
    const navOf = (html) => html.slice(html.indexOf('<nav class="fx-rail-nav"'), html.indexOf('</nav>'));
    const linksOf = (html) => navOf(html).match(/<a [^>]*href="#?\/(?:s\/|clients)[\s\S]*?<\/a>/g);
    const own = render(h(Rail, { label: 'Primary', brand, groups: [{ items: rows }, clients.group], storageKey: 'go:rail', goKeys: true }));
    const head = (state) => h('div', { className: 'lib-head' }, h('button', { type: 'button' }, 'Clients'), state.rows(clients.group));
    const html = render(h(Rail, { label: 'Primary', brand, groups: [{ items: rows }, { id: 'clients', section: head }], storageKey: 'go:rail', goKeys: true }));
    assert.equal(linksOf(html).length, 3, 'two things and the All row');
    assert.deepEqual(linksOf(html), linksOf(own), 'the very rows the group draws on its own, faces, fill and all');
    assert.match(navOf(html), /<div class="fx-rail-group" data-rail-section=""><div class="lib-head"><button type="button">Clients<\/button><div role="group" aria-label="Clients" data-rail-rows=""><a /, 'named by the group, under the heading the product drew');
    assert.doesNotMatch(navOf(html).slice(navOf(html).indexOf('data-rail-rows')), /fx-rail-key|aria-keyshortcuts|fx-rail-group-label/, 'no letter, and no second heading');
  });
});

const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const v9 = stripComments(read('css/den-v9.css'));

test('every class the go keys write is defined, and only v9 draws them', () => {
  const defined = new Set(['css/den-v9.css', 'css/ui.css', 'css/shell.css', 'css/palette.css'].flatMap((f) => [...read(f).matchAll(/\.(fx-[a-z0-9-]+)/g)].map((m) => m[1])));
  for (const cls of ['fx-go-hint', 'fx-kbd', 'fx-rail-key', 'fx-rail-group']) assert.ok(defined.has(cls), cls);
  assert.match(read('react/CommandPalette.tsx'), /going && document\.documentElement\.dataset\.den === "v9" && \(\s*\/\/[^\n]*\n[^\n]*\n\s*<div className="fx-go-hint" role="status">\s*<kbd className="fx-kbd">G<\/kbd>\s*<span>\{m\.goMode\}<\/span>/);
  // The shipped (non-v9) stylesheets never name the go keys: a product off v9 looks exactly as it did.
  for (const f of ['den.css', 'ui.css', 'shell.css', 'palette.css']) assert.doesNotMatch(read(`css/${f}`), /fx-go-hint|data-fx-go|fx-rail-key/, f);
  for (const [, selector] of v9.matchAll(/([^{}]*(?:fx-go-hint|data-fx-go)[^{}]*)\{/g)) {
    for (const part of selector.split(',')) assert.match(part.trim(), /^:root\[data-den="v9"\]/, part);
  }
});

test('under v9 the letters rest hidden, light up while armed, and stay out of the icon column', () => {
  const ruleAt = (selector) => {
    const at = v9.indexOf(`${selector} {`);
    assert.ok(at >= 0, `no rule ${selector}`);
    return { at, body: v9.slice(at, v9.indexOf('}', at)) };
  };
  const rest = ruleAt(':root:is([data-den="v9"], [data-den-rail="v9"]) .fx-rail-key');
  const armed = ruleAt(':root[data-den="v9"][data-fx-go] .fx-rail-key,\n  :root[data-den="v9"] [data-fx-go] .fx-rail-key');
  const collapsed = ruleAt(':root:is([data-den="v9"], [data-den-rail="v9"]) .fx-rail-collapsed .fx-rail-key');
  assert.match(rest.body, /display: none;/);
  assert.match(armed.body, /display: block;/);
  assert.match(collapsed.body, /display: none;/);
  // Same specificity, so source order decides: the icon column comes after go mode.
  assert.ok(rest.at < armed.at && armed.at < collapsed.at);
});

test('the Rail stays opt-in: sections and tooltips need what a product passes today', () => {
  const rail = read('react/Rail.tsx');
  assert.match(rail, /title=\{letter \? goTitle\(item\.label, letter, words\) : collapsed \? item\.label : undefined\}/);
  assert.match(rail, /const isSection = \(group: RailGroup \| RailSection\): group is RailSection => "section" in group;/);
  assert.match(rail, /const drawn = \(event\.target as HTMLElement\)\.closest\?\.<HTMLElement>\("\[data-rail-rows\]"\) \?\? null;\n\s*if \(!drawn && \(event\.target as HTMLElement\)\.closest\?\.\("\[data-rail-section\]"\)\) return;/, "a section's own block keeps its own arrow keys");
  assert.match(rail, /\[\.\.\.\(drawn \?\? event\.currentTarget\)\.querySelectorAll<HTMLElement>\(ROWS\)\]\.filter\(\(el\) => el\.offsetParent !== null && \(drawn !== null \|\| !el\.closest\("\[data-rail-section\]"\)\)\)/, "rows the rail drew in a section walk among themselves, and the nav's walk passes a section by");
  assert.equal(PALETTE_MESSAGES.goMode, 'Go to…');
});
