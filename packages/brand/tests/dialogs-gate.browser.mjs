/** G1's and G6's gate kit read the dialog on top (testing/gate.mjs `dialogs`). A confirm opened from inside another
 * dialog renders after it (ConfirmProvider draws after its children), and the kit took the first open dialog in DOM
 * order: the one underneath, which names nothing, so a confirm that said exactly what it discards and who will see it
 * was reported as asking without saying. Run with PLAYWRIGHT_MODULE pointing to Playwright; CHROMIUM_EXECUTABLE
 * optionally selects an installed browser. No server and no build: the route is a page the test writes.
 */
import assert from 'node:assert/strict';
import { undoOrNameIt, warnBeforeItLeaves } from '../testing/index.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] });
const page = await browser.newPage();

/** A members dialog whose two buttons each open a confirm over it, drawn after it in the document. */
const screen = `<!doctype html><title>t</title><main><h1>Sales</h1>
  <dialog id="members" aria-label="Members"><h2>Members</h2>
    <button onclick="document.getElementById('remove').showModal()">Remove Dana</button>
    <button onclick="document.getElementById('send').showModal()">Send to Northwind</button>
  </dialog></main>
  <dialog id="remove" role="alertdialog"><h2>Remove Dana?</h2><p class="fx-dialog-message">Dana loses access to Sales and its 12 pages.</p><button>Remove</button></dialog>
  <dialog id="send" role="alertdialog"><h2>Send outside Codefox?</h2><p class="fx-dialog-message">Everyone at Northwind will see it.</p><button>Send</button></dialog>`;
const open = async (p) => p.setContent(screen);
const before = (p) => p.evaluate(() => document.getElementById('members').showModal());

try {
  const undone = await undoOrNameIt(page, { open, controls: [{ route: '/sales', control: 'button:has-text("Remove Dana")', object: '12 pages', before }] });
  assert.deepEqual(undone, { gate: 'G1 undo or name it', checked: 1 });
  const warned = await warnBeforeItLeaves(page, { open, controls: [{ route: '/sales', control: 'button:has-text("Send to Northwind")', audience: 'Everyone at Northwind', before }] });
  assert.deepEqual(warned, { gate: 'G6 warn before it leaves', checked: 1 });
  console.log('G1 and G6 kit: a confirm opened over another dialog is the one read.');
} finally {
  await browser.close();
}
