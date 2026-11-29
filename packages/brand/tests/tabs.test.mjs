import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tabKey, tabValue, tabHref, tabIds } from '../react/tabs-state.ts';

const items = [{ value: 'notes' }, { value: 'locked', disabled: true }, { value: 'summary' }, { value: 'chat' }];
test('tabs skip disabled items, wrap, and select on arrows in automatic mode', () => {
  assert.deepEqual(tabKey(items, 'notes', 'ArrowRight'), { focus: 'summary', select: 'summary' });
  assert.deepEqual(tabKey(items, 'notes', 'ArrowLeft'), { focus: 'chat', select: 'chat' });
  assert.equal(tabKey(items, 'chat', 'Home').focus, 'notes');
  assert.equal(tabKey(items, 'notes', 'End').focus, 'chat');
  assert.equal(tabKey(items, 'notes', 'ArrowDown'), null);
  assert.equal(tabKey(items, 'notes', '['), null);
  assert.equal(tabKey([], '', 'Home'), null);
});
test('manual tabs move focus without selecting until Enter or Space', () => {
  assert.deepEqual(tabKey(items, 'notes', 'ArrowRight', 'manual'), { focus: 'summary' });
  for (const key of ['Enter', ' ']) assert.deepEqual(tabKey(items, 'summary', key, 'manual'), { focus: 'summary', select: 'summary' });
  assert.equal(tabKey(items, 'locked', 'Enter', 'manual'), null);
  assert.equal(tabKey(items, 'notes', 'ArrowRight', 'auto', true).focus, 'chat');
});
test('stale remembered or controlled values fall back to the first enabled tab', () => {
  assert.equal(tabValue(items, 'locked'), 'notes');
  assert.equal(tabValue(items, 'missing'), 'notes');
  assert.equal(tabValue(items, 'chat'), 'chat');
  assert.equal(tabValue([{ value: 'locked', disabled: true }], 'locked'), undefined);
});
test('tab URLs preserve filters, repeated params and fragments on the same record', () => {
  assert.equal(tabHref('/meetings/42?owner=priya&tag=a&tag=b&tab=notes#record', '?tab=summary'), '/meetings/42?owner=priya&tag=a&tag=b&tab=summary#record');
  assert.equal(tabHref('/meetings/42?owner=priya', '/meetings/42?tab=chat#thread'), '/meetings/42?owner=priya&tab=chat#thread');
  assert.equal(tabHref('/meetings/42?owner=priya', '/meetings/43?tab=chat'), '/meetings/43?tab=chat');
  assert.equal(tabHref('/meetings/42', 'https://example.com/help'), 'https://example.com/help');
});
test('tab and panel IDs are paired and collision-free for punctuation', () => {
  assert.notDeepEqual(tabIds('a', 'summary notes'), tabIds('a', 'summary-notes'));
  assert.notDeepEqual(tabIds('a', 'summary'), tabIds('b', 'summary'));
});
