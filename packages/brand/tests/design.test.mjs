// Design-slop gate: impeccable's deterministic detector must find nothing in
// the built styleguide beyond the accepted baseline below.
// A new finding fails this test: fix it, or (if it is a deliberate design
// decision) add its snippet here with the reason.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Snippet prefixes of the accepted findings, each with its reason
const ACCEPTED = [
  '2.7:1 (need 4.5:1) — text #e9843a on #ffffff', // byline device - locked canon
  '2.5:1 (need 4.5:1) — text #e9843a on #faf8f5', // byline device - locked canon
  '2.7:1 (need 4.5:1) — text #ffffff on #e9843a', // primary buttons + DON'T pane - founder ruling
  '2.6:1 (need 4.5:1) — text #fafafa on #e9843a', // same ruling - machine primary now wears the foreground token
  '4.45:1 (need 4.5:1) — text #3e7a99 on #faf8f5', // DON'T pane - deliberate violation
  '1.8:1 (need 4.5:1) — text #c9bfae on #ffffff', // anchor-mock decorative dots
];

/*
 * The pinned detector, not whatever the registry is publishing today.
 *
 * `npx impeccable` resolves to the local binary when dependencies are installed and silently downloads the latest
 * release when they are not. The two disagree: a run in a worktree with no `node_modules` here
 * fetched a newer detector, which reported eleven low-contrast findings against the dark canvas that the pinned
 * 3.5.0 does not report — and the result was read as "the gate is red on main" when CI, which runs `npm ci`, was
 * green. A test whose verdict depends on an uninstalled dependency is a test that lies in exactly one direction,
 * so this resolves the binary itself and says what to do when it is absent.
 */
const detector = join(root, 'node_modules', '.bin', 'impeccable');

test('impeccable: no design findings beyond the documented baseline', () => {
  assert.ok(
    existsSync(detector),
    `the pinned detector is not installed at ${detector} — run \`npm ci\` in packages/brand. ` +
      'Do not fall back to npx: it resolves a different version and reports different findings.',
  );
  let out;
  try {
    out = execFileSync(detector, ['detect', 'dist/styleguide.html', '--json'],
      { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    // the detector exits 1 whenever it has findings - the JSON is still on stdout
    if (!e.stdout) throw e;
    out = e.stdout;
  }
  const findings = JSON.parse(out);
  const unexpected = findings.filter(f => !ACCEPTED.some(a => f.snippet.startsWith(a)));
  assert.deepEqual(unexpected.map(f => `${f.antipattern}: ${f.snippet}`), [],
    'new design findings - fix them, or extend the baseline with the reason');
});
