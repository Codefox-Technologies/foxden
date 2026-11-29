/** G3's gate kit picks the visible Help (testing/help.mjs). A product may draw Help twice, in the top bar from 900px
 * and in the phone's drawer below it (Library does), and the hidden copy can come first in the document: the kit
 * took `.first()` of every `button[aria-keyshortcuts="?"]`, found it hidden and reported "no Help" on every route.
 * Run with PLAYWRIGHT_MODULE pointing to Playwright; CHROMIUM_EXECUTABLE optionally selects an installed browser.
 * No server and no build: each route is a page the test writes.
 */
import assert from 'node:assert/strict';
import { helpSaysWhatItShows, GateFailure } from '../testing/index.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

/** A screen with a hidden Help first (the drawer's) and the top bar's after it; each opens its own page text. */
const screen = (about) => `<!doctype html><title>t</title><h1 class="fx-page-title">A screen</h1>
  <aside style="display:none"><button aria-keyshortcuts="?" onclick="this.nextElementSibling.hidden=false">Help</button><div class="fx-help-page" hidden>Drawer copy</div></aside>
  <header><button aria-keyshortcuts="?" onclick="this.nextElementSibling.hidden=false">Help</button><div class="fx-help-page" hidden>${about}</div></header>`;
const open = (texts) => async (p, route) => p.setContent(screen(texts[route]));

try {
  const texts = { '/a': 'Every document waiting for a signature.', '/b': 'The templates you send from.' };
  const done = await helpSaysWhatItShows(page, { routes: ['/a', '/b'], open: open(texts) });
  assert.deepEqual(done, { gate: 'G3 Help says what it shows', checked: 2 });

  // It still fails what it should: two screens with one text.
  await assert.rejects(helpSaysWhatItShows(page, { routes: ['/a', '/b'], open: open({ '/a': 'Same.', '/b': 'Same.' }) }),
    (error) => error instanceof GateFailure && /one Help text for 2 screens/.test(error.message));
  // And a screen whose only Help is hidden has none.
  await assert.rejects(helpSaysWhatItShows(page, { routes: ['/a'], open: async (p) => p.setContent('<h1>A</h1><button aria-keyshortcuts="?" style="display:none">Help</button>') }),
    (error) => error instanceof GateFailure && /no Help/.test(error.message));
  console.log('G3 kit: the visible Help is the one opened, past a hidden copy first in the document.');
} finally {
  await browser.close();
}
