// packages/brand/tests/desktop-notice-pref.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onDesktopNoticesChange, setDesktopNoticesWanted } from '../react/desktop-notice-pref.ts';

/**
 * The bell's Desktop row and a screen that says what it is set to (Cape's console) each hold the choice; turning it
 * off in the bell must reach the other at once, not on the next reload.
 */
test('turning desktop notices off or on tells every screen showing the choice', () => {
  const heard = [];
  const stop = onDesktopNoticesChange(on => heard.push(on));
  setDesktopNoticesWanted(false);
  setDesktopNoticesWanted(true);
  stop();
  setDesktopNoticesWanted(false);
  assert.deepEqual(heard, [false, true]);
});
