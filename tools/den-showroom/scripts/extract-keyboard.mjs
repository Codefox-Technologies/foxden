/** Generate each interactive component's keyboard table by driving its headless
 * key function, never by typing what the keys do. Every sentence below is chosen
 * by what the function returned for a fixture, so a changed key function changes
 * its table.
 *
 * What is written by hand is routing only: which function a component calls,
 * which keys reach it (`only`), how it remaps keys (`map`), and the APG pattern it follows. A
 * component whose keyboard is the browser's own (a native dialog, details or
 * radio) carries a `native` sentence instead of rows.
 */
import { writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rove, menuTypeahead, menuSeek } from '../../../packages/brand/react/overlay.ts';
import { comboboxKey, tagKey } from '../../../packages/brand/react/combobox-state.ts';
import { treeKey } from '../../../packages/brand/react/tree-state.ts';
import { tabKey } from '../../../packages/brand/react/tabs-state.ts';
import { moveDate } from '../../../packages/brand/react/calendar-grid.ts';
import { boardKeyMove } from '../../../packages/brand/react/board-state.ts';
import { reorderKey } from '../../../packages/brand/react/sortable-state.ts';
import { pinKey } from '../../../packages/brand/react/pin-state.ts';
import { numberKey } from '../../../packages/brand/react/number-input.ts';
import { seekKey } from '../../../packages/brand/react/media-state.ts';
import { pageFromKey } from '../../../packages/brand/react/pdf-layout.ts';
import { paneKeyStep } from '../../../packages/brand/react/rail-state.ts';
import { sliderKey } from '../../../packages/brand/react/slider-state.ts';
import { goStep, KEY_GAP_MS } from '../../../packages/brand/react/keys.ts';

const here = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const APG = 'https://www.w3.org/WAI/ARIA/apg/patterns/';
const pattern = (name, path) => ({ name, href: `${APG}${path}/` });

/** Every key a probe is offered. `Letter` stands for any printable character. */
const KEYS = ['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End', 'PageUp', 'PageDown', 'Enter', ' ', 'Escape', 'Backspace', 'Delete', ',', '*', 'Letter'];
const keyName = key => key === ' ' ? 'Space' : key;
const raw = key => key === 'Letter' ? 'b' : key;

/** A roving-focus answer in words: next, previous, first or last, and what happens at an end. */
function roveWords(noun, key, { wrap = true, map = {} } = {}) {
  const k = map[key] ?? key;
  const count = 5, mid = 2;
  const to = rove(k, count, mid, wrap);
  if (to === null) return null;
  if (to === mid + 1) return `Moves to the next ${noun}, ${rove(k, count, count - 1, wrap) === 0 ? 'wrapping from the last to the first' : 'stopping at the last'}`;
  if (to === mid - 1) return `Moves to the previous ${noun}, ${rove(k, count, 0, wrap) === count - 1 ? 'wrapping from the first to the last' : 'stopping at the first'}`;
  if (to === 0) return `Moves to the first ${noun}`;
  if (to === count - 1) return `Moves to the last ${noun}`;
  return null;
}

/** Typeahead in words, from what menuTypeahead does with letters typed quickly, repeated, and after a pause. */
function typeaheadWords(noun) {
  const labels = ['Archive', 'Board', 'Brief', 'Budget', 'Cases'];
  const first = menuTypeahead(labels, 0, 'b', { text: '', at: 0 }, 1000);
  if (first.index !== 1) return null;
  const clauses = [`Moves to the next ${noun} whose name starts with the letter`];
  if (menuTypeahead(labels, first.index, 'r', first, 1100).index === 2) clauses.push('typing quickly matches more of the name');
  if (menuTypeahead(labels, first.index, 'b', first, 1100).index === 2) clauses.push('repeating a letter cycles through the matches');
  return clauses.join('; ');
}

const seekWords = (noun) => menuSeek(['Archive', 'Board', 'Brief'], 0, 'b') === 1 ? `Moves to the next ${noun} whose name starts with the letter` : null;

/** A list driven by `rove` (and optionally typeahead), as a menu, a list or a group of buttons. */
function roving(noun, options = {}) {
  return key => {
    if (key === 'Letter') return options.typeahead === 'menu' ? typeaheadWords(noun) : options.typeahead === 'seek' ? seekWords(noun) : null;
    const words = roveWords(noun, key, options);
    return words && options.chooses ? `${words}, and chooses it` : words;
  };
}

const options = ['Archive', 'Board', 'Brief', 'Budget', 'Cases', 'Deals'].map((label, i) => ({ value: label.toLowerCase(), label, disabled: i === 1 }));
const choose = (active, key, open = true) => comboboxKey({ open, active, query: 'a' }, key, options);
function combobox(key) {
  const k = raw(key);
  if (key === 'Escape') {
    const shut = choose(3, 'Escape');
    return shut.open === false && !shut.clear ? `Closes the list${choose(3, 'Escape', false).clear ? '; with the list already closed, clears the value' : ''}` : null;
  }
  if (key === 'Enter') return choose(3, 'Enter').selected === options[3].value && !choose(3, 'Enter').open ? 'Chooses the active option and closes the list' : null;
  const next = choose(3, k);
  if (next.active === 3) return null;
  const skips = choose(0, 'ArrowDown').active === 2 ? ' enabled' : '';
  const words = next.active === 4 ? `Moves to the next${skips} option, ${choose(5, k).active === 0 ? 'wrapping from the last to the first' : 'stopping at the last'}`
    : next.active === 2 ? `Moves to the previous${skips} option, ${choose(0, k).active === 5 ? 'wrapping from the first to the last' : 'stopping at the first'}`
    : next.active === 0 ? 'Moves to the first option'
    : next.active === 5 ? 'Moves to the last option' : null;
  if (!words) return null;
  // Combobox and TagInput pass Home and End on only while the list is open.
  if (key === 'Home' || key === 'End') return `${words} in the open list`;
  const opened = choose(-1, k, false);
  return opened.open && opened.active >= 0 ? `${words}; opens the list when it is closed` : words;
}

/** TagInput reads the same answers differently: choosing keeps the list open for the
 * next token, and Escape's clear empties the typed text, not the chosen tokens. */
function tags(key) {
  if (key === 'Backspace') return tagKey(['Legal', 'Renewal'], '', 'Backspace').length === 1 ? 'Removes the last token when the text is empty' : null;
  const custom = (key === ',' || key === 'Enter') && tagKey(['Legal'], 'Renewal', key, true).length === 2 && tagKey(['Legal'], 'Renewal', key, false).length === 1
    ? 'With custom values allowed, adds the typed text as a token' : null;
  if (key === ',') return custom;
  if (key === 'Enter') return [choose(3, 'Enter').selected === options[3].value && 'Adds the active option as a token; the list stays open for the next', custom && `${custom} when no option is active`].filter(Boolean).join('. ') || null;
  if (key === 'Escape') return choose(3, 'Escape').open === false ? `Closes the list${choose(3, 'Escape', false).clear ? '; with the list already closed, clears the typed text' : ''}` : null;
  return combobox(key);
}

const tree = [
  { id: 'sales', label: 'Sales', children: [{ id: 'brief', label: 'Brief', children: [{ id: 'notes', label: 'Notes' }] }, { id: 'board', label: 'Board' }] },
  { id: 'support', label: 'Support', children: [{ id: 'faq', label: 'Answers' }] },
  { id: 'archive', label: 'Archive' },
];
function treeWords(key) {
  const at = (id, expanded = []) => treeKey(tree, expanded, id, raw(key), { text: '', at: 0 }, 1000);
  const result = at('support');
  if (!result.handled) return null;
  if (key === 'ArrowRight') {
    const opens = at('sales').expanded.includes('sales');
    const enters = at('sales', ['sales']).focus === 'brief';
    return opens && enters ? 'Opens a closed item; on an open item, moves to its first child' : null;
  }
  if (key === 'ArrowLeft') {
    const closes = !at('sales', ['sales']).expanded.includes('sales');
    const parent = at('board', ['sales']).focus === 'sales';
    return closes && parent ? 'Closes an open item; otherwise moves to its parent' : null;
  }
  if (key === '*') return at('sales').expanded.includes('support') ? 'Opens every closed item at the same level' : null;
  if (result.activate === 'support') return 'Activates the item: follows its link, or selects it';
  const wrap = key === 'ArrowDown' ? at('archive').focus === 'sales' : key === 'ArrowUp' ? at('sales').focus === 'archive' : false;
  if (key === 'ArrowDown' && result.focus === 'archive') return `Moves to the next visible item, ${wrap ? 'wrapping' : 'stopping at the last'}`;
  if (key === 'ArrowUp' && result.focus === 'sales') return `Moves to the previous visible item, ${wrap ? 'wrapping' : 'stopping at the first'}`;
  if (result.focus === 'sales') return 'Moves to the first item';
  if (result.focus === 'archive') return 'Moves to the last visible item';
  return null;
}
/** Tree typeahead runs through menuTypeahead as well; probe it on the tree's own labels. */
function treeTypeahead() {
  const result = treeKey(tree, [], 'sales', 'a', { text: '', at: 0 }, 1000);
  return result.handled && result.focus === 'archive' ? typeaheadWords('item') : null;
}

const tabs = ['overview', 'summary', 'signers', 'audit', 'files', 'notes'].map(value => ({ value, disabled: value === 'signers' }));
function tabWords(key) {
  const k = raw(key);
  const auto = tabKey(tabs, 'audit', k);
  if (!auto) return null;
  if (key === 'Enter' || key === ' ') {
    if (auto.select !== 'audit') return null;
    return tabKey(tabs, 'audit', 'ArrowRight', 'manual')?.select === undefined ? 'Selects the focused tab (with `activation="manual"`, the arrows only move focus and this selects)' : 'Selects the focused tab';
  }
  const where = { files: 'next', summary: 'previous', overview: 'first', notes: 'last' }[auto.focus];
  if (!where) return null;
  let words = `Moves to the ${where} tab`;
  if (where === 'previous') words += ', skipping disabled tabs';
  if (where === 'next' && tabKey(tabs, 'notes', k)?.focus === 'overview') words += ', wrapping from the last to the first';
  if (where === 'previous' && tabKey(tabs, 'overview', k)?.focus === 'notes') words += ', wrapping from the first to the last';
  if (auto.select === auto.focus) words += ', and selects it';
  const rtl = tabKey(tabs, 'audit', k, 'auto', true);
  if (rtl && rtl.focus !== auto.focus) words += '; right-to-left text reverses the arrows';
  return words;
}

function dateWords(key, mods) {
  const day = '2026-11-11';
  const next = moveDate(day, raw(key), { weekStartsOn: 1, shiftKey: mods.shift });
  if (next === null) return null;
  const words = {
    '2026-11-10': 'the previous day', '2026-11-12': 'the next day', '2026-11-04': 'the same day last week', '2026-11-18': 'the same day next week',
    '2026-10-11': 'the same day last month', '2026-12-11': 'the same day next month', '2025-11-11': 'the same day last year', '2027-11-11': 'the same day next year',
    '2026-11-09': 'the first day of the week', '2026-11-15': 'the last day of the week',
  }[next];
  if (!words) return null;
  return `Moves to ${words}`;
}

const lanes = () => [{ id: 'lead', title: 'Lead', items: [{ id: 'a', title: 'Northwind' }, { id: 'b', title: 'Lumenworks' }] }, { id: 'proposal', title: 'Proposal', items: [{ id: 'c', title: 'Halden' }] }, { id: 'won', title: 'Won', items: [] }];
function boardWords(key, mods) {
  const event = { key: raw(key), altKey: mods.alt };
  const columns = lanes();
  const move = boardKeyMove(columns, key === 'ArrowUp' ? 'b' : key === 'ArrowLeft' ? 'c' : key === 'ArrowRight' ? 'c' : 'a', event);
  if (!move) return null;
  if (key === 'ArrowDown' && move.columnId === 'lead' && move.index === 1) return 'Moves the card down one place in its column';
  if (key === 'ArrowUp' && move.columnId === 'lead' && move.index === 0) return 'Moves the card up one place in its column';
  if (key === 'ArrowRight' && move.columnId === 'won' && move.index === 0) return 'Moves the card to the end of the next column';
  if (key === 'ArrowLeft' && move.columnId === 'lead' && move.index === 2) return 'Moves the card to the end of the previous column';
  return null;
}

function reorderWords(key, mods) {
  const by = reorderKey({ key: raw(key), altKey: mods.alt });
  return by === -1 ? 'Moves the item up one place, and announces its new position' : by === 1 ? 'Moves the item down one place, and announces its new position' : null;
}

function pinWords(key) {
  const change = pinKey(['4', '2', '7', '', ''], 2, raw(key));
  if (!change) return null;
  if (key === 'Backspace') return change.slots[2] === '' && change.focus === 2 && pinKey(['4', '2', '', '', ''], 2, 'Backspace')?.focus === 1 ? 'Clears the digit; in an empty box, moves back and clears the one before' : null;
  if (key === 'Delete') return change.slots[2] === '' && change.focus === 2 ? 'Clears the digit and stays in the box' : null;
  return { 1: 'Moves to the previous box', 3: 'Moves to the next box', 0: 'Moves to the first box', 4: 'Moves to the last box' }[change.focus] ?? null;
}

function numberWords(key, mods) {
  const options = { min: 1, max: 100, step: 1 };
  const next = numberKey(raw(key), '50', options, mods.shift);
  if (next === null) return null;
  if (next === '1') return 'Sets the minimum, when there is one';
  if (next === '100') return 'Sets the maximum, when there is one';
  const by = Number(next) - 50;
  return `${by > 0 ? 'Increases' : 'Decreases'} the value by ${Math.abs(by) === 1 ? 'one step' : `${Math.abs(by)} steps`}, within the minimum and maximum`;
}

function seekWords2(key, mods) {
  const next = seekKey(60, raw(key), 300, mods.shift);
  if (next === undefined) return null;
  if (next === 0) return 'Seeks to the start';
  if (next === 300) return 'Seeks to the end';
  const by = next - 60;
  return `Seeks ${by > 0 ? 'forward' : 'back'} ${Math.abs(by)} seconds`;
}

function pageWords(key) {
  const next = pageFromKey(raw(key), 3, 10);
  return next === null ? null : { 1: 'Goes to the first page', 10: 'Goes to the last page', 2: 'Goes to the previous page', 4: 'Goes to the next page' }[next] ?? null;
}

function paneWords(key, mods) {
  const bounds = { min: 200, max: 500, initial: 300 };
  const step = paneKeyStep(raw(key), { width: 300, shift: mods.shift, collapsible: false }, bounds);
  const folding = paneKeyStep(raw(key), { width: 300, shift: mods.shift, collapsible: true }, bounds);
  if (!step && !folding) return null;
  if (!step && folding?.toggle) return 'Collapses or reopens the pane, when it can collapse';
  if (step.width === 200) return 'Narrows the pane to its minimum';
  if (step.width === 500) return 'Widens the pane to its maximum';
  const by = step.width - 300;
  let words = `${by < 0 ? 'Narrows' : 'Widens'} the pane by ${Math.abs(by)}px`;
  if (by < 0 && paneKeyStep(raw(key), { width: 205, shift: mods.shift, collapsible: true }, bounds)?.toggle) words += '; past its minimum, collapses it when it can collapse';
  if (by > 0 && paneKeyStep(raw(key), { width: 0, shift: mods.shift, collapsed: true, collapsible: true }, bounds)?.toggle) words += '; reopens it when collapsed';
  return words;
}

function sliderWords(key) {
  const next = sliderKey(50, raw(key), { min: 0, max: 100, step: 1 });
  return next === null ? null : `${next > 50 ? 'Increases' : 'Decreases'} the value by ${Math.abs(next - 50)} steps`;
}

/** SuiteKeys' go mode in words, from what goStep answers: G arms, a letter goes, anything else or the gap leaves. */
function goWords() {
  const body = { tagName: 'BODY', closest: () => null };
  const press = (mode, key, now, target = body) => goStep(mode, { key, metaKey: false, ctrlKey: false, altKey: false, target }, { h: '/' }, { now });
  const armed = press(null, 'g', 0).mode;
  if (!armed) return [];
  const goes = press(armed, 'h', KEY_GAP_MS - 1).to === '/';
  const escape = press(armed, 'Escape', 1);
  const lapses = press(armed, 'h', KEY_GAP_MS).to === null;
  const typing = press(null, 'g', 0, { tagName: 'INPUT', type: 'text' }).mode === null;
  return [goes && lapses && !escape.mode && !escape.handled && typing
    && `G arms go to: under v9 the rail lights its letters and "Go to…" appears. A page's letter within ${KEY_GAP_MS / 1000} seconds goes there; Escape, any other key or the pause leaves it, and Escape still closes what it closes. G never arms while typing, in a menu or under a modal.`];
}

const native = {
  dialog: 'A native `<dialog>` opened with `showModal()`: the browser closes it on Escape and keeps focus inside while it is open.',
  details: 'Native `<details>`: Enter or Space on a heading opens or closes its panel.',
  checkbox: 'A native checkbox: Space checks or unchecks it.',
  radio: 'Native radio buttons: the arrow keys move to and choose the next or previous option, and Tab leaves the group.',
  switch: 'A native checkbox with the switch role: Space turns it on or off.',
  range: 'A native range input: the arrow keys move one step, and Home and End go to the ends.',
};

/** The routing table: one row per component that has a keyboard of its own. */
export const SPEC = [
  { components: ['Combobox/Combobox'], file: 'Combobox.tsx', source: [['comboboxKey', 'combobox-state.ts']], apg: pattern('Combobox', 'combobox'), only: ['ArrowUp', 'ArrowDown', 'Enter', 'Escape', 'Home', 'End'], probe: combobox },
  { components: ['TagInput/TagInput', 'TagInput/MultiSelect'], file: 'TagInput.tsx', source: [['comboboxKey', 'combobox-state.ts'], ['tagKey', 'combobox-state.ts']], apg: pattern('Combobox', 'combobox'), only: ['ArrowUp', 'ArrowDown', 'Enter', 'Escape', 'Home', 'End', 'Backspace', ','], probe: tags },
  { components: ['Mentions/MentionsTextarea'], file: 'Mentions.tsx', source: [['rove', 'overlay.ts']], apg: pattern('Combobox', 'combobox'), probe: key => { const words = roveWords('person', key); return words && `${words}, while the list is open`; } },
  { components: ['CommandPalette/CommandPalette'], file: 'CommandPalette.tsx', source: [['rove', 'overlay.ts']], apg: pattern('Combobox', 'combobox'), only: ['ArrowDown', 'ArrowUp'], probe: roving('result') },
  { components: ['CommandPalette/SuiteKeys'], file: 'CommandPalette.tsx', source: [['rove', 'overlay.ts'], ['goStep', 'keys.ts']], apg: pattern('Combobox', 'combobox'), only: ['ArrowDown', 'ArrowUp'], probe: roving('result'), notes: goWords },
  { components: ['Tree/Tree'], file: 'Tree.tsx', source: [['treeKey', 'tree-state.ts']], apg: pattern('Tree view', 'treeview'), probe: key => key === 'Letter' ? treeTypeahead() : treeWords(key) },
  { components: ['Tabs/Tabs'], file: 'Tabs.tsx', source: [['tabKey', 'tabs-state.ts']], apg: pattern('Tabs', 'tabs'), probe: tabWords },
  { components: ['Notifications/NotificationPanel'], file: 'Notifications.tsx', source: [['tabKey', 'tabs-state.ts']], apg: pattern('Tabs', 'tabs'), probe: tabWords },
  { components: ['Popover/Menu', 'Popover/MenuButton', 'Popover/MenuContent', 'ContextMenu/ContextMenu'], file: 'Popover.tsx', source: [['rove', 'overlay.ts'], ['menuTypeahead', 'overlay.ts']], apg: pattern('Menu button', 'menu-button'), probe: roving('item', { typeahead: 'menu' }) },
  { components: ['List/List'], file: 'List.tsx', source: [['rove', 'overlay.ts'], ['menuTypeahead', 'overlay.ts']], apg: null, probe: roving('row', { wrap: false, typeahead: 'menu' }) },
  { components: ['Filter/FilterPicker'], file: 'Filter.tsx', source: [['rove', 'overlay.ts'], ['menuSeek', 'overlay.ts']], apg: pattern('Listbox', 'listbox'), probe: roving('option', { typeahead: 'seek' }) },
  { components: ['Filter/Segmented'], file: 'Filter.tsx', source: [['rove', 'overlay.ts']], apg: pattern('Radio group', 'radio'), map: { ArrowRight: 'ArrowDown', ArrowLeft: 'ArrowUp' }, probe: roving('segment', { map: { ArrowRight: 'ArrowDown', ArrowLeft: 'ArrowUp' }, chooses: true }) },
  { components: ['Toggle/ToggleGroup'], file: 'Toggle.tsx', source: [['rove', 'overlay.ts']], apg: pattern('Toolbar', 'toolbar'), map: { ArrowRight: 'ArrowDown', ArrowLeft: 'ArrowUp' }, probe: roving('button', { map: { ArrowRight: 'ArrowDown', ArrowLeft: 'ArrowUp' } }) },
  { components: ['ChartTip/ChartTip'], file: 'ChartTip.tsx', source: [['rove', 'overlay.ts']], apg: null, map: { ArrowRight: 'ArrowDown', ArrowLeft: 'ArrowUp' }, probe: roving('reading', { wrap: false, map: { ArrowRight: 'ArrowDown', ArrowLeft: 'ArrowUp' } }) },
  { components: ['Rail/Rail'], file: 'Rail.tsx', source: [['rove', 'overlay.ts']], apg: null, probe: roving('row', { wrap: false }) },
  { components: ['Calendar/Calendar', 'DateField/DatePicker', 'DateField/DateRangePicker'], file: 'Calendar.tsx', source: [['moveDate', 'calendar-grid.ts']], apg: { name: 'Date picker dialog', href: `${APG}dialog-modal/examples/datepicker-dialog/` }, shift: true, probe: dateWords,
    notes: () => [moveDate('2026-11-30', 'ArrowRight', { max: '2026-11-30' }) === '2026-11-30' && moveDate('2026-11-01', 'ArrowLeft', { min: '2026-11-01' }) === '2026-11-01' && 'Movement stops at the earliest and latest allowed dates.'] },
  { components: ['Board/Board'], file: 'Board.tsx', source: [['boardKeyMove', 'board-state.ts']], apg: null, alt: true, probe: boardWords },
  { components: ['SortableList/SortableList'], file: 'SortableList.tsx', source: [['reorderKey', 'sortable-state.ts']], apg: null, alt: true, probe: reorderWords },
  { components: ['PinInput/PinInput'], file: 'PinInput.tsx', source: [['pinKey', 'pin-state.ts']], apg: null, probe: pinWords },
  { components: ['inputs/NumberInput'], file: 'inputs.tsx', source: [['numberKey', 'number-input.ts']], apg: pattern('Spinbutton', 'spinbutton'), shift: true, probe: numberWords },
  { components: ['AudioPlayer/AudioPlayer', 'AudioPlayer/Waveform'], file: 'AudioPlayer.tsx', source: [['seekKey', 'media-state.ts']], apg: pattern('Slider', 'slider'), shift: true, probe: seekWords2 },
  { components: ['PdfPages/PdfPages'], file: 'PdfPages.tsx', source: [['pageFromKey', 'pdf-layout.ts']], apg: null, probe: pageWords },
  { components: ['PaneHandle/PaneHandle', 'SplitPane/SplitPane'], file: 'PaneHandle.tsx', source: [['paneKeyStep', 'rail-state.ts']], apg: pattern('Window splitter', 'windowsplitter'), shift: true, probe: paneWords,
    // PaneHandle swaps Left and Right before calling paneKeyStep when its pane opens to the other side.
    notes: () => ['A handle on a pane that opens to the left swaps the arrows, so each arrow moves the edge the way it points.'] },
  { components: ['Slider/Slider'], file: 'Slider.tsx', source: [['sliderKey', 'slider-state.ts']], apg: pattern('Slider', 'slider'), native: native.range, probe: sliderWords },
  { components: ['Slider/RangeSlider'], file: 'Slider.tsx', source: [['sliderKey', 'slider-state.ts']], apg: pattern('Multi-thumb slider', 'slider-multithumb'), native: native.range, probe: sliderWords },
  { components: ['Dialog/Dialog', 'Dialog/Drawer', 'Dialog/ConfirmDialog'], file: 'Dialog.tsx', source: [], apg: pattern('Dialog (modal)', 'dialog-modal'), native: native.dialog },
  { components: ['Navigation/Accordion'], file: 'Navigation.tsx', source: [], apg: pattern('Accordion', 'accordion'), native: native.details },
  { components: ['Choice/Checkbox', 'Choice/CheckboxGroup'], file: 'Choice.tsx', source: [], apg: pattern('Checkbox', 'checkbox'), native: native.checkbox },
  { components: ['Choice/RadioGroup', 'Choice/RadioCards'], file: 'Choice.tsx', source: [], apg: pattern('Radio group', 'radio'), native: native.radio },
  { components: ['Choice/Switch'], file: 'Choice.tsx', source: [], apg: pattern('Switch', 'switch'), native: native.switch },
];

/** Probe every key (and the modified keys a component reads), and merge keys that do the same thing. */
export function keyboardTables() {
  const output = {};
  for (const spec of SPEC) {
    const rows = [];
    if (spec.probe) for (const key of KEYS) {
      if (spec.only && !spec.only.includes(key)) continue;
      const events = [{ chord: [keyName(key)], mods: {} }];
      if (spec.shift) events.push({ chord: ['Shift', keyName(key)], mods: { shift: true } });
      if (spec.alt) events.splice(0, 1, { chord: ['Alt', keyName(key)], mods: { alt: true } });
      for (const { chord, mods } of events) {
        const does = spec.probe(key, mods);
        // A Shift chord that does what the plain key does is not a row of its own.
        if (!does || (mods.shift && rows.some(row => row.does === does))) continue;
        const same = rows.find(row => row.does === does);
        if (same) same.keys.push(chord); else rows.push({ keys: [chord], does });
      }
    }
    const entry = {
      source: spec.source.map(([fn, module]) => ({ fn, module: `react/${module}` })),
      apg: spec.apg,
      ...(spec.native ? { native: spec.native } : {}),
      ...(spec.notes ? { notes: spec.notes().filter(Boolean) } : {}),
      keys: rows,
    };
    for (const component of spec.components) output[component] = entry;
  }
  return output;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const tables = keyboardTables();
  writeFileSync(resolve(here, 'src/generated/keyboard.json'), JSON.stringify(tables, null, 2) + '\n');
  console.log(`keyboard: ${Object.keys(tables).length} components, ${Object.values(tables).reduce((n, t) => n + t.keys.length, 0)} generated rows`);
}
