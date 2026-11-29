// The den gate kit (the checks of what done means for a
// product): the gates a test can check, as plain ES modules a product's
// Playwright imports through its `packages/brand` symlink. Each takes the
// page and the product's routes, and throws a GateFailure listing every
// problem it found; it returns what it checked when nothing was.
//
//   import { frame, plainWords } from '../packages/brand/testing/index.mjs';
//   test('G5 one frame', async ({ page }) => { await frame(page, { routes }); });
//
// The gates that read the source rather than a page are tests in
// packages/brand (G1's danger confirm, G10, G11) and the plain-words grep.
export { GateFailure, visit, atRest, SETTLE_MS } from './gate.mjs';
export { frame, SIZES } from './frame.mjs';
export { plainWords, plainWordsFor, findPlainWords, PLAIN_WORDS } from './plain-words.mjs';
export { helpSaysWhatItShows } from './help.mjs';
export { figuresLeadSomewhere } from './figures.mjs';
export { everythingWithinReach } from './reach.mjs';
export { undoOrNameIt, DESTRUCTIVE } from './undo.mjs';
export { warnBeforeItLeaves, SENDING } from './leave.mjs';
export { failureSaysWhatToDo, BARE_FAILURE } from './failure.mjs';
