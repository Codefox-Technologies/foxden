import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moveCard, columnSummary, boardKeyMove, boardAnnouncement, boardStay } from '../react/board-state.ts';
const columns = () => [
  { id: 'qualified', title: 'Qualified', items: [{ id: 'a', title: 'Halcyon Health', value: 40000 }, { id: 'b', title: 'Pearl Textiles', value: 12000 }] },
  { id: 'negotiation', title: 'Negotiation', limit: 1, items: [{ id: 'c', title: 'Meridian Logistics', value: 6000 }] },
];
test('moves within a column without mutating the input', () => {
  const before = columns();
  const next = moveCard(before, { cardId: 'a', columnId: 'qualified', index: 1 });
  assert.deepEqual(next[0].items.map(i => i.id), ['b', 'a']);
  assert.deepEqual(before[0].items.map(i => i.id), ['a', 'b']);
});
test('moves across columns, clamps positions, and keeps advisory limits', () => {
  const next = moveCard(columns(), { cardId: 'a', columnId: 'negotiation', index: 99 });
  assert.deepEqual(next[1].items.map(i => i.id), ['c', 'a']);
  assert.deepEqual(columnSummary(next[1]), { count: 2, total: 46000, overLimit: true, limit: 1 });
  assert.equal(boardAnnouncement(next, 'a'), 'Halcyon Health moved to Negotiation, position 2 of 2.');
  assert.deepEqual(columnSummary({ items: [{ id: 'x', title: 'Unpriced' }, { id: 'y', title: 'Bad import', value: NaN }], limit: 2 }), { count: 2, total: 0, overLimit: false, limit: 2 });
});
test('invalid, disabled and unchanged moves retain the original reference', () => {
  const c = columns();
  for (const move of [{ cardId: 'missing', columnId: 'qualified', index: 0 }, { cardId: 'a', columnId: 'missing', index: 0 }, { cardId: 'a', columnId: 'qualified', index: 0 }, { cardId: 'a', columnId: 'qualified', index: NaN }]) assert.equal(moveCard(c, move), c);
  c[0].items[0].disabled = true;
  assert.equal(moveCard(c, { cardId: 'a', columnId: 'negotiation', index: 0 }), c);
});
test('Alt arrows nudge and change columns, with boundary and modifier guards', () => {
  const c = columns();
  assert.deepEqual(boardKeyMove(c, 'a', { key: 'ArrowDown', altKey: true }), { cardId: 'a', columnId: 'qualified', index: 1 });
  const right = boardKeyMove(c, 'a', { key: 'ArrowRight', altKey: true });
  assert.deepEqual(right, { cardId: 'a', columnId: 'negotiation', index: 1 });
  assert.equal(boardAnnouncement(moveCard(c, right), 'a'), 'Halcyon Health moved to Negotiation, position 2 of 2.');
  for (const event of [{ key: 'ArrowLeft', altKey: true }, { key: 'ArrowUp', altKey: true }, { key: 'ArrowRight', altKey: false }, { key: 'ArrowRight', altKey: true, ctrlKey: true }, { key: 'ArrowRight', altKey: true, isComposing: true }]) assert.equal(boardKeyMove(c, 'a', event), null);
});
test('groups caption consecutive columns, and columns outside every group run uncaptioned', async () => {
  const { boardSegments } = await import('../react/board-state.ts');
  const lanes = ['booked', 'sat', 'qualified', 'scoping', 'won'].map(id => ({ id }));
  const groups = [{ label: 'Leads, not opportunities yet', columns: ['booked', 'sat'] }, { label: 'Opportunities', columns: ['qualified', 'scoping'] }];
  assert.deepEqual(boardSegments(lanes, groups).map(({ group, label, columns }) => [group, label, columns.map(c => c.id)]), [
    [0, 'Leads, not opportunities yet', ['booked', 'sat']],
    [1, 'Opportunities', ['qualified', 'scoping']],
    [-1, undefined, ['won']],
  ]);
  assert.deepEqual(boardSegments(lanes, []).map(s => s.columns.length), [5], 'no groups, one uncaptioned run');
  const split = boardSegments([{ id: 'a' }, { id: 'x' }, { id: 'b' }], [{ label: 'Pair', columns: ['a', 'b'] }]);
  assert.deepEqual(split.map(s => [s.label, s.columns.map(c => c.id)]), [['Pair', ['a']], [undefined, ['x']], ['Pair', ['b']]], 'a caption never reorders columns');
});

test('a keyboard move that cannot happen says why, and one that will says nothing here', () => {
  // Measured: Alt+ArrowUp on the first card did nothing and said nothing.
  const c = columns();
  assert.equal(boardStay(c, 'a', { key: 'ArrowUp', altKey: true }), 'Halcyon Health is already first in Qualified.');
  assert.equal(boardStay(c, 'b', { key: 'ArrowDown', altKey: true }), 'Pearl Textiles is already last in Qualified.');
  assert.equal(boardStay(c, 'a', { key: 'ArrowLeft', altKey: true }), 'Halcyon Health is already in the first column, Qualified.');
  assert.equal(boardStay(c, 'c', { key: 'ArrowRight', altKey: true }), 'Meridian Logistics is already in the last column, Negotiation.');
  assert.equal(boardStay(c, 'a', { key: 'ArrowDown', altKey: true }), null);
  assert.equal(boardStay(c, 'a', { key: 'ArrowRight', altKey: true }), null);
  assert.equal(boardStay(c, 'a', { key: 'ArrowUp', altKey: false }), null, 'a plain arrow is not a move');
  assert.equal(boardStay(c, 'a', { key: 'ArrowUp', altKey: true, shiftKey: true }), null);
  assert.equal(boardStay(c, 'a', { key: 'Enter', altKey: true }), null);
  c[1].disabled = true;
  assert.equal(boardStay(c, 'a', { key: 'ArrowRight', altKey: true }), 'Halcyon Health cannot move there.');
});

test('a column loaded in part counts what it declares, never fewer than it holds, and a move carries one record', () => {
  // Fennec loads a column's first cards and counts the rest on the server: the head says 12 while it holds two.
  const c = [{ ...columns()[0], count: 12 }, columns()[1]];
  assert.deepEqual(columnSummary(c[0]), { count: 12, total: 52000, overLimit: false, limit: undefined });
  assert.equal(columnSummary({ items: c[0].items, count: 1 }).count, 2, 'a stale count never undercounts the cards drawn');
  const out = moveCard(c, { cardId: 'a', columnId: 'negotiation', index: 0 });
  assert.equal(out[0].count, 11);
  assert.equal(out[1].count, undefined, 'a column that declared nothing still counts its cards');
  const back = moveCard([{ ...out[0] }, { ...out[1], count: 4 }], { cardId: 'a', columnId: 'qualified', index: 0 });
  assert.deepEqual([back[0].count, back[1].count], [12, 3]);
  assert.equal(moveCard(c, { cardId: 'a', columnId: 'qualified', index: 1 })[0].count, 12, 'a reorder keeps the count');
});

test('a column that cannot receive a card still gives one up, and a move into it changes nothing', () => {
  const c = columns();
  c[1].noDrop = true;
  assert.equal(moveCard(c, { cardId: 'a', columnId: 'negotiation', index: 0 }), c);
  const out = moveCard(c, { cardId: 'c', columnId: 'qualified', index: 0 });
  assert.deepEqual(out[0].items.map(i => i.id), ['c', 'a', 'b']);
  assert.deepEqual(moveCard(c, { cardId: 'c', columnId: 'negotiation', index: 0 }), c, 'its own column, same place');
});

test('a column that holds a page of a longer list counts the longer list', () => {
  const c = columns();
  c[0].count = 40;
  assert.equal(columnSummary(c[0]).count, 40);
  assert.equal(columnSummary(c[1]).count, 1);});
