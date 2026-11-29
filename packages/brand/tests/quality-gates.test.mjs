// What "done" means for a product (guidelines/den-library.md section 2): the
// gates a shared component or the source can hold for every product at once.
// The gates a page shows are the kit in testing/, which a product runs in its
// own e2e; Escape in a real browser is tests/escape.browser.mjs.
//
// Already held before this file, and not repeated here: the shortcut sheet is
// built from goToLetters (tests/shortcuts.test.mjs), no product asks through
// window.confirm (tests/overlay.test.mjs), an undo toast keeps no clock and
// toastError says the reason in plain words (tests/toast-store.test.mjs), and
// a busy confirm holds against Escape (the showroom's behaviour run).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { goToLetters } from '../react/keys.ts';
import { everywhere } from '../react/shortcuts.ts';
import { capThings, THINGS_CAP } from '../react/things-state.ts';
import { dismissWork, failWork, finishWork, getWork, resetWork, startWork, subscribeWork, updateWork, workNotifications, workProgress, workSummary } from '../react/background-work.ts';
import { PLAIN_WORDS, findPlainWords, plainWordsFor } from '../testing/plain-words.mjs';
import { copyIn, grepPlainWords } from '../testing/plain-words-grep.mjs';
import * as kit from '../testing/index.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..');
const read = (path) => readFileSync(join(here, '..', path), 'utf8');

/* G1, undo or name it: a danger confirm always says what it discards. */

// The call sites that asked before this gate, by file and title. The list only
// shrinks: write the message and take the line out. A new one fails.
const ASKS_WITHOUT_A_MESSAGE = [
  'products/arctic/components/settings/CalendarPanel.tsx: Disconnect your calendar?',
  'products/arctic/components/settings/PeoplePanel.tsx: Revoke the invitation to ${i.email}?',
];

function balanced(source, at) {
  let depth = 0;
  for (let i = at; i < source.length; i++) {
    if ('({['.includes(source[i])) depth++;
    else if (')}]'.includes(source[i]) && --depth === 0) return source.slice(at, i + 1);
  }
  return source.slice(at);
}

const titleOf = (text) => (text.match(/title:\s*(["'`])((?:\\.|(?!\1).)*)\1/)?.[2] ?? text.replace(/^["'`]|["'`]$/g, '')).trim();
const names = (text) => /\bmessage\s*[:=]|\.\.\.|tone:\s*["']primary["']|tone=["']primary["']/.test(text);
const promptHasMessage = (text) => /\?\s+\S/.test(text);

function asksWithoutAMessage(file, source) {
  const found = [];
  for (const [, ask] of source.matchAll(/(?:const|let)\s+(\w+)\s*=\s*useConfirm\(\)/g)) {
    for (const call of source.matchAll(new RegExp(`(?<![\\w.])${ask}\\(`, 'g'))) {
      const arg = balanced(source, call.index + ask.length).slice(1, -1).trim();
      if (/^["'`]/.test(arg) ? !promptHasMessage(arg.slice(1, -1)) : arg.startsWith('{') && !names(arg)) found.push(`${file}: ${titleOf(arg)}`);
    }
  }
  for (const call of source.matchAll(/guardSubmit\(\s*\w+\s*,\s*/g)) {
    const rest = source.slice(call.index + call[0].length);
    if (/^["'`]/.test(rest)) {
      const text = rest.slice(1, rest.indexOf(rest[0], 1));
      if (!promptHasMessage(text)) found.push(`${file}: ${text}`);
    } else if (rest.startsWith('{') && !names(balanced(rest, 0))) found.push(`${file}: ${titleOf(balanced(rest, 0))}`);
  }
  for (const tag of source.matchAll(/<ConfirmDialog\b[\s\S]*?\/>/g)) if (!names(tag[0])) found.push(`${file}: ${titleOf(tag[0].replace(/title=\{?/, 'title: '))}`);
  return found;
}

test('G1: no product draws a danger confirm without a message saying what it discards', () => {
  const found = [];
  const walk = (dir) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink() || ['node_modules', '.next', 'dist'].includes(entry.name)) continue;
      if (entry.isDirectory()) walk(path);
      else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) found.push(...asksWithoutAMessage(path.slice(repo.length + 1), readFileSync(path, 'utf8')));
    }
  };
  walk(join(repo, 'products'));
  const known = new Set(ASKS_WITHOUT_A_MESSAGE);
  assert.deepEqual([...new Set(found.filter((line) => !known.has(line)))], [], 'Say what the confirm discards in its message (canon 10)');
  for (const line of known) assert.ok(found.includes(line), `${line} now says what it discards: take it off ASKS_WITHOUT_A_MESSAGE`);
});

test('G1: the scan sees an ask without a message, and lets a named one or a primary through', () => {
  const file = 'x.tsx';
  assert.deepEqual(asksWithoutAMessage(file, 'const confirm = useConfirm(); confirm({ title: "Delete it?", confirmLabel: "Delete" });'), ['x.tsx: Delete it?']);
  assert.deepEqual(asksWithoutAMessage(file, 'const ask = useConfirm(); ask({ title: "Void it?", message: "Priya\'s signature will be discarded." });'), []);
  assert.deepEqual(asksWithoutAMessage(file, 'const ask = useConfirm(); ask({ title: "Publish?", tone: "primary" });'), []);
  assert.deepEqual(asksWithoutAMessage(file, 'guardSubmit(confirm, "Delete this note?")'), ['x.tsx: Delete this note?']);
  assert.deepEqual(asksWithoutAMessage(file, 'guardSubmit(confirm, "Delete this note? It goes for everyone.")'), []);
  assert.deepEqual(asksWithoutAMessage(file, '<ConfirmDialog open title="Void it?" onConfirm={a} onCancel={b} />'), ['x.tsx: Void it?']);
});

test('G1: a confirm draws its message as the dialog\'s description, and Cancel holds a danger confirm\'s focus', () => {
  const dialog = read('react/Dialog.tsx');
  assert.match(dialog, /message \? <DialogDescription className="fx-dialog-message">\{message\}<\/DialogDescription>/);
  assert.match(dialog, /data-autofocus=\{danger \? "" : undefined\}/);
});

/* G10, keys that last: a capped group of things takes no letter. */

test('G10: key false takes no letter and moves nobody else\'s', () => {
  const fixed = [{ label: 'Home' }, { label: 'Rooms', key: 'o' }, { label: 'Settings' }];
  const things = ['Fieldmed', 'Delta Recovery', 'Apex Rigging Technologies'].map((label) => ({ label, key: false }));
  const before = goToLetters(fixed);
  const after = goToLetters([...fixed, ...things]);
  assert.deepEqual([...after].map(([letter, item]) => [letter, item.label]), [...before].map(([letter, item]) => [letter, item.label]));
  const sheet = everywhere(after, { mac: false });
  assert.ok(sheet.rows.every((row) => !things.some((thing) => row.label.includes(thing.label))), 'no g jump to a thing in the sheet');
});

test('G10: every row thingsGroup draws, the All row too, takes key false', () => {
  const source = read('react/Things.tsx');
  assert.match(source, /const rowOf = [\s\S]*?key: false,/);
  assert.match(source, /const all: RailItem = \{[^}]*key: false \}/);
});

test('G10: Help and the palette draw the sheet from shortcuts.ts, and no product hand-types a g jump', () => {
  assert.match(read('react/Help.tsx'), /import (?:type )?\{[^}]*\bShortcutRow, (?:type )?ShortcutSection \} from "\.\/shortcuts"/);
  assert.match(read('react/CommandPalette.tsx'), /goToLetters\(destinations\)/);
  const typed = [];
  const walk = (dir) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink() || ['node_modules', '.next', 'dist'].includes(entry.name)) continue;
      if (entry.isDirectory()) walk(path);
      else if (/\.tsx?$/.test(entry.name) && /keys:\s*\[\s*["']g["']\s*,/.test(readFileSync(path, 'utf8'))) typed.push(path.slice(repo.length + 1));
    }
  };
  walk(join(repo, 'products'));
  assert.deepEqual(typed, [], 'build g rows with everywhere(goToLetters(items)) so a moved letter is never stale');
});

/* G11, Escape always works: what the source guarantees; the browser proof is tests/escape.browser.mjs. */

test('G11: every overlay closes on Escape and gives the focus back to what opened it', () => {
  const dialog = read('react/Dialog.tsx');
  assert.match(dialog, /event\.key !== "Escape"/, 'Dialog hears Escape on the document');
  assert.match(dialog, /showModal\(\)/, 'a modal dialog is native, so the browser returns the focus to its opener');
  const popover = read('react/Popover.tsx');
  assert.match(popover, /if \(event\.key !== "Escape"\) return;[\s\S]{0,800}state\.triggerRef\.current\?\.focus\(\)/, 'a popover or menu closes on Escape and refocuses its trigger');
  assert.match(popover, /\.fx-popover\[popover\]:not\(\[data-leaving\]\):not\(\[hidden\]\)/, 'the topmost panel is a real one, never a still picture in the same class');
  assert.match(read('react/HoverCard.tsx'), /\.fx-popover\[popover\]:not\(\[hidden\]\):not\(\[data-leaving\]\)/, 'a hover card finds the topmost real panel too');
  assert.match(popover, /useKeydown\(\(event\) => event\.key === "Escape" && hide\(\)/, 'a tooltip hides on Escape');
  assert.match(read('react/ContextMenu.tsx'), /if \(!next\) \{ setPoint\(undefined\); target\.current\?\.focus\(\); \}/, 'a context menu returns the focus to its target');
});

/* G9, everything within reach, and the cap behind it. */

test('capThings: pinned first, then recent, then the list, up to the cap; the current one always', () => {
  const things = 'abcdefghij'.split('').map((id) => ({ href: `/${id}` }));
  const hrefs = (list) => list.map((thing) => thing.href).join(' ');
  assert.equal(THINGS_CAP, 6);
  assert.equal(hrefs(capThings(things).shown), '/a /b /c /d /e /f', 'a new person still sees a group');
  const order = { pinned: ['/j', '/c'], recent: ['/e', '/c', '/a', '/h', '/b', '/i'] };
  assert.equal(hrefs(capThings(things, order).shown), '/j /c /e /a /h /b');
  assert.equal(hrefs(capThings(things, { ...order, current: '/g' }).shown), '/j /c /e /a /h /b /g', 'the current one past the cap');
  assert.equal(hrefs(capThings(things, { ...order, current: '/a' }).shown), '/j /c /e /a /h /b', 'already shown, not twice');
  assert.equal(hrefs(capThings(things, { ...order, cap: 3 }).hidden), '/a /b /d /f /g /h /i');
  assert.equal(capThings(things, { pinned: ['/gone'] }).shown.length, 6, 'a pin whose thing has gone is not drawn');
});

/* G2, one place for background work. */

beforeEach(() => resetWork());

test('G2: work starts, counts, ends or fails in one shared place, and listeners hear each change', () => {
  let heard = 0;
  const stop = subscribeWork(() => heard++);
  startWork('import', 'The Sales import', { total: 12 }, 1_000);
  updateWork('import', { done: 3 });
  assert.deepEqual(workSummary(getWork()), { state: 'busy', text: 'The Sales import, 3 of 12' });
  startWork('render', 'The PDF of Mutual NDA', {}, 2_000);
  assert.deepEqual(workSummary(getWork()), { state: 'busy', text: '2 tasks running' });
  finishWork('render', { detail: 'Saved to Documents' }, 3_000);
  failWork('import', 'The repository refused the key. Ask whoever runs this instance to renew it.', {}, 4_000);
  assert.deepEqual(workSummary(getWork()), { state: 'error', text: 'The Sales import failed' }, 'a failure shows first, until it is cleared');
  dismissWork('import');
  assert.deepEqual(workSummary(getWork()), { state: 'idle', text: '' }, 'quiet when nothing runs');
  assert.equal(heard, 6);
  stop();
  startWork('again', 'Another', {}, 5_000);
  assert.equal(heard, 6);
});

test('G2: starting the same id restarts it in place, and progress reads as far as it is known', () => {
  startWork('sync', 'The git sync', {}, 1_000);
  failWork('sync', 'Offline.', {}, 2_000);
  startWork('sync', 'The git sync', {}, 3_000);
  assert.equal(getWork().length, 1);
  assert.equal(getWork()[0].state, 'running');
  assert.equal(workProgress({ ...getWork()[0], done: 1240 }), '1,240 so far');
  assert.equal(workProgress({ ...getWork()[0], done: 3, total: 4 }), '3 of 4');
  assert.equal(workProgress(getWork()[0]), '');
});

test('G2: each end reaches the bell as a row, newest first, with its words', () => {
  startWork('a', 'The Sales import', {}, 1_000);
  startWork('b', 'The transcript', {}, 1_000);
  finishWork('a', { detail: '418 pages' }, 2_000);
  failWork('b', 'The recording was empty.', {}, 3_000);
  const rows = workNotifications(getWork());
  assert.deepEqual(rows.map((row) => [row.id, row.title, row.body, row.tone, row.readAt]), [
    ['work:b', 'The transcript failed', 'The recording was empty.', 'danger', null],
    ['work:a', 'The Sales import finished', '418 pages', 'success', null],
  ]);
  assert.equal(rows[0].createdAt, new Date(3_000).toISOString());
});

/* G4, plain words: the list is data, and the library's own words pass it. */

test('G4: every plain-words entry names its word, compiles, and finds what a review saw', () => {
  for (const entry of [...PLAIN_WORDS.suite, ...PLAIN_WORDS.identifiers, ...Object.values(PLAIN_WORDS.products).flat()]) {
    assert.ok(entry.term && entry.why && entry.seen, JSON.stringify(entry));
    assert.ok(entry.instead === null || entry.instead.length > 0, entry.term);
    assert.doesNotThrow(() => new RegExp(entry.match), entry.term);
  }
  const library = plainWordsFor({ product: 'library' });
  const hits = (text) => findPlainWords(text, library).map((hit) => hit.term);
  assert.deepEqual(hits('Set ANTHROPIC_API_KEY and AI_MODEL_* to turn it on'), ['a variable name', 'a variable name']);
  assert.deepEqual(hits('AI (MCP) · Session key_RzLqW16G'), ['MCP', 'Session key_...', 'a key or record id']);
  assert.deepEqual(hits('quietfox42 <hugo@codefox.ai>'), ['an address in a git author']);
  assert.deepEqual(hits('AI writes directly'), ['AI writes directly']);
  assert.deepEqual(hits('New artifact · Mirrored · Accepted proposal'), ['mirrored', 'artifact', 'propose, proposal']);
  assert.deepEqual(hits('Its locked cut, and two locked cuts'), ['locked cut', 'locked cut']);
  assert.deepEqual(hits('Written by Claude for Bea · From git · Suggest'), []);
  assert.deepEqual(findPlainWords('New artifact', plainWordsFor()), [], 'a product\'s words bind that product only');
});

test('G4: the grep reads copy, never code keys', () => {
  assert.deepEqual(copyIn('if (kind === "mirrored") return <p>Pages from a mirrored repo</p>;').map((piece) => piece.text), ['Pages from a mirrored repo']);
  assert.deepEqual(copyIn('const tabs = [ALL_VIEW as View<T>, UNREAD_VIEW as View<T>];').map((piece) => piece.text), []);
  assert.deepEqual(copyIn('`Imported ${count} pages`').map((piece) => piece.text), ['Imported   pages']);
});

test('G4: the library writes no plain-words entry of its own', () => {
  // The console line is for a developer, not a screen.
  const hits = grepPlainWords(['react'], { root: join(here, '..'), ignore: ['fox-eggs.ts'] });
  assert.deepEqual(hits.map((hit) => `${hit.file}:${hit.line} ${hit.text}`), []);
});

/* The kit itself. */

test('the gate kit exports the eight page gates, each a function of the page and its routes', () => {
  for (const gate of ['frame', 'plainWords', 'helpSaysWhatItShows', 'figuresLeadSomewhere', 'everythingWithinReach', 'undoOrNameIt', 'warnBeforeItLeaves', 'failureSaysWhatToDo']) assert.equal(typeof kit[gate], 'function', gate);
  const failure = new kit.GateFailure('G5 one frame', ['1440 x 900: the title x is 297 on /a, 281 on /b, /c']);
  assert.equal(failure.message, 'G5 one frame: 1 problem\n  - 1440 x 900: the title x is 297 on /a, 281 on /b, /c');
});

test('the gate kit reads a page at rest: a visit waits for the arrival to settle, never for an endless loop', async () => {
  // A stand-in page whose evaluate runs here, over a document with a rise still under way and a spinner that never stops.
  // The rise starts only on the page's second frame, as a client screen's head does once it has mounted.
  const spinner = { playState: 'running', effect: { getComputedTiming: () => ({ endTime: Infinity }) }, finished: new Promise(() => {}) };
  const page = { goto: async () => {}, locator: () => ({ first: () => ({ waitFor: async () => {} }) }), evaluate: async (fn, arg) => fn(arg) };
  const had = { document: globalThis.document, requestAnimationFrame: globalThis.requestAnimationFrame };
  let frames, rise;
  globalThis.requestAnimationFrame = (paint) => setTimeout(() => paint(++frames), 5);
  globalThis.document = { fonts: { ready: Promise.resolve() }, getAnimations: () => (frames >= 2 ? [rise, spinner] : [spinner]) };
  try {
    for (const options of [{}, { open: async () => {} }]) {
      frames = 0;
      let land;
      rise = { playState: 'running', effect: { getComputedTiming: () => ({ endTime: 700 }) }, finished: new Promise((done) => { land = done; }) };
      let read = false;
      const visiting = kit.visit(page, '/a', options).then(() => { read = true; });
      await new Promise((done) => setTimeout(done, 80));
      assert.equal(read, false, 'measured mid-rise');
      rise.playState = 'finished';
      land();
      await visiting;
      assert.equal(read, true, 'the rise has landed and the spinner is still turning');
    }
  } finally {
    Object.assign(globalThis, had);
  }
  assert.ok(kit.SETTLE_MS > 0 && kit.SETTLE_MS <= 5_000, 'a rise that never lands is read anyway, soon');
});

test('G5: a band is compared only with bands holding the same parts on the same rows', async () => {
  const { rowsOf, bandKind } = await import('../testing/frame.mjs');
  const text = (top, bottom) => ({ top, bottom, control: false });
  const title = (top, bottom) => ({ top, bottom, control: false, title: true });
  assert.deepEqual(rowsOf([title(0, 33), { top: 4, bottom: 40, control: true }, text(44, 62)]), ['controls', 'text'], 'a title beside its buttons is one row');
  assert.deepEqual(rowsOf([text(18, 36), text(0, 18)]), ['text', 'text'], 'two wrapped lines are two rows');
  assert.deepEqual(rowsOf([title(0, 31), title(31, 62), text(66, 84)]), ['title', 'title', 'text'], 'a title that wraps holds a row a wrapped sentence does not');
  // Three screens at 390: a head whose description wraps, a head whose actions sit on a row of their own, and one like
  // the second whose band is taller than its parts make it.
  const head = (...rows) => ({ name: 'fx-page-head', boxes: rows.map((control, i) => ({ top: i * 40, bottom: i * 40 + 30, control })) });
  const scope = { name: 'lib-scope', boxes: [text(0, 18)] };
  const screens = {
    '/space': { height: 216, parts: [head(false, false, false), scope] },
    '/page': { height: 140, parts: [head(false, true), scope] },
    '/shared': { height: 150, parts: [head(false, true), scope] },
  };
  assert.notEqual(bandKind('band', screens['/space'].parts), bandKind('band', screens['/page'].parts));
  let at = '';
  const page = {
    viewportSize: () => null,
    setViewportSize: async () => {},
    goto: async (route) => { at = route; },
    locator: () => ({ first: () => ({ waitFor: async () => {} }) }),
    evaluate: async (fn) => (fn.name === 'measure' ? { title: { x: 297, y: 74 }, left: 297, right: 24, buttons: [], band: { composition: 'band', ...screens[at] } } : undefined),
  };
  const failure = await kit.frame(page, { routes: Object.keys(screens), sizes: [{ width: 390, height: 844 }] }).catch((error) => error);
  assert.deepEqual(failure.problems, ['390 x 844: the head band height (band: fx-page-head (text, controls) + lib-scope (text)) is 150 on /shared, 140 on /page']);
});

test('the gate kit needs nothing but node and the product\'s own Playwright', () => {
  for (const file of readdirSync(join(here, '..', 'testing'))) {
    for (const [, from] of read(`testing/${file}`).matchAll(/from ['"]([^'"]+)['"]/g)) assert.match(from, /^(?:\.\/|\.\.\/|node:)/, `${file} imports ${from}`);
  }
});
