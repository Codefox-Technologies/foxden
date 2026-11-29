// Horizontal arrows under dir="rtl": every row that roves or steps with
// ArrowLeft and ArrowRight reads them as the row runs, so ArrowLeft is the
// next item when the row starts on the right. The components pass the
// direction they are laid out in; these pure halves take it as an argument.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinKey, pinSlots } from '../react/pin-state.ts';
import { tabKey } from '../react/tabs-state.ts';
import { paneArrow, paneGrowth, paneKeyStep } from '../react/rail-state.ts';
import { pageFromKey } from '../react/pdf-layout.ts';
import { logicalPlacement, rove } from '../react/overlay.ts';
import { logicalKey } from '../react/locale-defaults.ts';
import { radioStep, radioTarget } from '../react/choice-state.ts';

test('a PIN moves to the next digit with ArrowLeft under rtl', () => {
  const slots = pinSlots('12', 4);
  assert.equal(pinKey(slots, 1, 'ArrowLeft', 'rtl').focus, 2);
  assert.equal(pinKey(slots, 1, 'ArrowRight', 'rtl').focus, 0);
  assert.equal(pinKey(slots, 3, 'ArrowLeft', 'rtl').focus, 3, 'the last box stays put');
  assert.equal(pinKey(slots, 1, 'ArrowLeft').focus, 0, 'left to right is unchanged');
  assert.equal(pinKey(slots, 1, 'Home', 'rtl').focus, 0, 'Home is the first digit either way');
  assert.deepEqual(pinKey(slots, 1, 'Backspace', 'rtl'), pinKey(slots, 1, 'Backspace'));
});

test('tabs step to the next tab with ArrowLeft under rtl', () => {
  const items = [{ value: 'notes' }, { value: 'summary' }, { value: 'chat', disabled: true }, { value: 'files' }];
  assert.deepEqual(tabKey(items, 'notes', 'ArrowLeft', 'auto', 'rtl'), { focus: 'summary', select: 'summary' });
  assert.deepEqual(tabKey(items, 'summary', 'ArrowLeft', 'manual', 'rtl'), { focus: 'files' }, 'a disabled tab is skipped');
  assert.equal(tabKey(items, 'notes', 'ArrowRight', 'auto', 'rtl').focus, 'files', 'ArrowRight wraps back to the end');
  assert.equal(tabKey(items, 'notes', 'ArrowRight').focus, 'summary');
  assert.equal(tabKey(items, 'files', 'End', 'auto', 'rtl').focus, 'files');
  assert.equal(tabKey(items, 'notes', 'ArrowDown', 'auto', 'rtl'), null);
});

test('a pane grows towards its free edge: right for a start pane, left for an end pane or under rtl', () => {
  assert.equal(paneGrowth(undefined, 'ltr'), 1, 'the rail, read left to right');
  assert.equal(paneGrowth(undefined, 'rtl'), -1, 'the measured bug: the rail on the right grew with ArrowRight');
  assert.equal(paneGrowth('start', 'rtl'), -1);
  assert.equal(paneGrowth('end', 'ltr'), -1);
  assert.equal(paneGrowth('end', 'rtl'), 1);
  const bounds = { min: 200, max: 360, initial: 248 };
  const step = (key, side, direction) => paneKeyStep(paneArrow(key, paneGrowth(side, direction)), { width: 248 }, bounds);
  assert.deepEqual(step('ArrowLeft', undefined, 'rtl'), { width: 264 }, 'under rtl ArrowLeft widens the rail');
  assert.deepEqual(step('ArrowRight', undefined, 'rtl'), { width: 232 });
  assert.deepEqual(step('ArrowRight', undefined, 'ltr'), { width: 264 });
  assert.equal(paneArrow('Home', -1), 'Home');
});

test('a PDF turns to the next page with ArrowLeft under rtl; the page keys do not flip', () => {
  assert.equal(pageFromKey('ArrowLeft', 2, 5, 'rtl'), 3);
  assert.equal(pageFromKey('ArrowRight', 2, 5, 'rtl'), 1);
  assert.equal(pageFromKey('ArrowLeft', 2, 5), 1);
  assert.equal(pageFromKey('PageDown', 2, 5, 'rtl'), 3);
  assert.equal(pageFromKey('ArrowLeft', 5, 5, 'rtl'), 5);
});

test('Segmented and ToggleGroup rove with ArrowLeft as the next item under rtl', () => {
  // Both map the logical arrow onto rove's vertical pair, as their key handlers do.
  const row = (key, direction) => { const logical = logicalKey(key, direction); return logical === 'ArrowRight' ? 'ArrowDown' : logical === 'ArrowLeft' ? 'ArrowUp' : logical; };
  assert.equal(rove(row('ArrowLeft', 'rtl'), 3, 0), 1);
  assert.equal(rove(row('ArrowRight', 'rtl'), 3, 0), 2, 'and it wraps as before');
  assert.equal(rove(row('ArrowRight', 'ltr'), 3, 0), 1);
  assert.equal(rove(row('End', 'rtl'), 3, 0), 2);
});

test('a radio group steps forward with ArrowLeft under rtl and wraps', () => {
  assert.equal(radioStep('ArrowLeft', 'rtl'), 1);
  assert.equal(radioStep('ArrowRight', 'rtl'), -1);
  assert.equal(radioStep('ArrowRight'), 1);
  assert.equal(radioStep('ArrowDown', 'rtl'), 0, 'vertical arrows stay native');
  assert.equal(radioTarget(3, 2, 1), 0);
  assert.equal(radioTarget(3, 0, -1), 2);
  assert.equal(radioTarget(0, 0, 1), -1);
  assert.equal(radioTarget(3, -1, 1), -1, 'a target outside the group moves nothing');
});

test('under rtl a submenu opens on the left and a menu aligns to its trigger\'s right edge', () => {
  assert.deepEqual(logicalPlacement('right', 'start', 'rtl'), { side: 'left', align: 'start' }, 'a submenu beside its row');
  assert.deepEqual(logicalPlacement('bottom', 'start', 'rtl'), { side: 'bottom', align: 'end' });
  assert.deepEqual(logicalPlacement('top', 'end', 'rtl'), { side: 'top', align: 'start' });
  assert.deepEqual(logicalPlacement('bottom', 'center', 'rtl'), { side: 'bottom', align: 'center' });
  assert.deepEqual(logicalPlacement('right', 'start'), { side: 'right', align: 'start' }, 'left to right is unchanged');
});
