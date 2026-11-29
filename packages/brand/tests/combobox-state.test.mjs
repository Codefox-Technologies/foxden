import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterOptions, comboboxKey, choosingAnnouncement, latestRequest, addTag, removeTag, tagKey, toggleValue, normaliseHex, swatchInk } from '../react/combobox-state.ts';
const options = [{ value: 'pr', label: 'Priya Raman', detail: 'priya@lumenworks.example' }, { value: 'tk', label: 'Tobias Kerr', disabled: true }, { value: 'me', label: 'Marcus Ellery' }];
test('search matches labels and details and offers a distinct custom value last', () => {
  assert.equal(filterOptions(options, 'LUMEN')[0].value, 'pr');
  assert.equal(filterOptions(options, 'new', true).at(-1).custom, true);
  assert.equal(filterOptions(options, 'Priya Raman', true).length, 1);
  assert.deepEqual(filterOptions(options, 'missing'), []);
});
test('keyboard skips disabled choices, wraps, selects, and closes before clearing', () => {
  let state = { open: true, active: 0, query: 'Priya' };
  assert.equal(comboboxKey(state, 'ArrowDown', options).active, 2);
  assert.equal(comboboxKey({ ...state, active: 2 }, 'ArrowDown', options).active, 0);
  assert.equal(comboboxKey({ ...state, active: 2 }, 'ArrowDown', options, false).active, 2);
  assert.equal(comboboxKey(state, 'End', options).active, 2);
  assert.equal(comboboxKey(state, 'Home', options).active, 0);
  assert.equal(comboboxKey(state, 'Enter', options).selected, 'pr');
  assert.equal(comboboxKey({ ...state, active: 1 }, 'Enter', options).selected, undefined);
  state = comboboxKey(state, 'Escape', options);
  assert.equal(state.open, false); assert.equal(state.query, 'Priya');
  assert.equal(comboboxKey(state, 'Escape', options).clear, true);
  assert.equal(comboboxKey(state, 'ArrowUp', []).active, -1);
});
test('nothing is chosen that nobody chose: a bare Enter is the form\'s', () => {
  // Measured: focus "Copy recipient", press Enter, and the value became Priya Raman.
  const closed = { open: false, active: -1, query: '' };
  assert.equal(comboboxKey(closed, 'Enter', options).handled, false);
  assert.equal(comboboxKey(closed, 'Enter', options).selected, undefined);
  const opened = { open: true, active: -1, query: '' };
  assert.equal(comboboxKey(opened, 'Enter', options).handled, false);
  assert.equal(comboboxKey(opened, 'Enter', options).selected, undefined);
  assert.equal(comboboxKey({ ...opened, active: 2 }, 'Enter', options).selected, 'me');
});
test('Escape closes or reverts, and otherwise belongs to the dialog around the field', () => {
  const open = comboboxKey({ open: true, active: 0, query: '' }, 'Escape', options);
  assert.equal(open.handled, true); assert.equal(open.open, false);
  const typed = comboboxKey({ open: false, active: -1, query: 'Pri' }, 'Escape', options);
  assert.equal(typed.handled, true); assert.equal(typed.clear, true); assert.equal(typed.query, '');
  const idle = comboboxKey({ open: false, active: -1, query: '' }, 'Escape', options);
  assert.equal(idle.handled, false, 'a closed, untouched field leaves Escape to its dialog');
  assert.equal(idle.clear, false);
});
test('an arrow opens a closed list on the current value, else on the first or last choice', () => {
  const closed = { open: false, active: -1, query: '' };
  assert.deepEqual([comboboxKey(closed, 'ArrowDown', options).open, comboboxKey(closed, 'ArrowDown', options).active], [true, 0]);
  assert.equal(comboboxKey(closed, 'ArrowUp', options).active, 2);
  assert.equal(comboboxKey({ ...closed, current: 2 }, 'ArrowDown', options).active, 2);
  assert.equal(comboboxKey({ ...closed, current: 2 }, 'ArrowUp', options).active, 2);
  assert.equal(comboboxKey({ ...closed, current: 1 }, 'ArrowDown', options).active, 0, 'a disabled current value is skipped');
  assert.equal(comboboxKey({ open: true, active: -1, query: '' }, 'ArrowDown', options).active, 0);
  assert.equal(comboboxKey({ open: true, active: -1, query: '' }, 'ArrowUp', options).active, 2);
  assert.equal(comboboxKey(closed, 'Home', options).handled, true);
  assert.equal(comboboxKey(closed, 'Tab', options).handled, false);
});
test('the field\'s status says the count, the wait or the failure, as React Aria announces it', () => {
  assert.equal(choosingAnnouncement('ready', 3), '3 options available.');
  assert.equal(choosingAnnouncement('ready', 1), '1 option available.');
  assert.equal(choosingAnnouncement('ready', 0), 'No matches found.');
  assert.equal(choosingAnnouncement('ready', 0, 'No reviewers have joined this workspace.'), 'No reviewers have joined this workspace.');
  assert.equal(choosingAnnouncement('loading', 0), 'Finding options…');
  assert.equal(choosingAnnouncement('error', 0), 'Could not load options.');
});
test('latest request rejects a slow result and invalidated requests', async () => {
  const gate = latestRequest(); const first = gate.begin(); const second = gate.begin();
  await Promise.resolve(); assert.equal(gate.isCurrent(first), false); assert.equal(gate.isCurrent(second), true);
  gate.invalidate(); assert.equal(gate.isCurrent(second), false);
});
test('tags trim, deduplicate, honour max, remove and backspace only an empty query', () => {
  assert.deepEqual(addTag(['Priya'], ' Priya '), ['Priya']);
  assert.deepEqual(addTag(['Priya'], 'Tobias', 1), ['Priya']);
  assert.deepEqual(addTag([], '   '), []);
  assert.deepEqual(addTag([], ' Audit '), ['Audit']);
  assert.deepEqual(removeTag(['Audit', 'Review'], 'Audit'), ['Review']);
  assert.deepEqual(tagKey(['Audit', 'Review'], '', 'Backspace'), ['Audit']);
  assert.deepEqual(tagKey(['Audit'], 'R', 'Backspace'), ['Audit']);
  assert.deepEqual(tagKey([], 'Renewal', ',', true), ['Renewal']);
  assert.deepEqual(tagKey([], 'Renewal', 'Enter', false), []);
});
test('toggle groups support single and multiple independent values', () => {
  assert.equal(toggleValue('one', 'two', 'single'), 'two');
  assert.equal(toggleValue('one', 'one', 'single'), '');
  assert.deepEqual(toggleValue(['one'], 'two', 'multiple'), ['one', 'two']);
  assert.deepEqual(toggleValue(['one', 'two'], 'one', 'multiple'), ['two']);
});
test('colour fields accept only six digits and choose a contrasting check', () => {
  assert.equal(normaliseHex(' #3a6ea5 '), '#3A6EA5');
  for (const invalid of ['#fff', 'red', '#12345678', '123456', '#gg0000']) assert.equal(normaliseHex(invalid), null);
  assert.equal(swatchInk('#FFFFFF'), 'dark'); assert.equal(swatchInk('#000000'), 'light');
});
