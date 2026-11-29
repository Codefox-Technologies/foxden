// packages/brand/tests/notification-feed.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { arrivalKeys, arrivedRows, badgeText, bellLabel, dayBucket, groupByDay, rowTime, unreadOf, UNREAD_VIEW } from '../react/notification-feed.ts';

/**
 * react/notification-feed.ts is the arithmetic under the bell's panel: which day
 * heading a row sits under, what the badge prints, and the time a row shows.
 * Every product's feed is drawn by it, so a wrong bucket is wrong everywhere.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// Wednesday 15:00 local.
const now = new Date(2026, 9, 29, 15, 0).getTime();
const at = (d, h = 10, m = 0, s = 0) => new Date(2026, 9, d, h, m, s).toISOString();

test('a row sits under its own calendar day, not a 24-hour window', () => {
  assert.equal(dayBucket(at(29, 0, 5), now), 'Today');
  // 23:59 last night is fifteen hours ago and still yesterday.
  assert.equal(dayBucket(at(28, 23, 59), now), 'Yesterday');
  assert.equal(dayBucket(at(28, 0, 0), now), 'Yesterday');
  assert.equal(dayBucket(at(23, 9), now), 'This week');
  assert.equal(dayBucket(at(22, 23, 59), now), 'Earlier');
});

test('groups come newest first, in calendar order, and an empty heading is not drawn', () => {
  const items = [
    { id: 'a', createdAt: at(20), readAt: null },
    { id: 'b', createdAt: at(29, 9), readAt: null },
    { id: 'c', createdAt: at(29, 14), readAt: at(29, 14) },
  ];
  const groups = groupByDay(items, now);
  assert.deepEqual(groups.map((g) => g.day), ['Today', 'Earlier']);
  assert.deepEqual(groups[0].items.map((n) => n.id), ['c', 'b']);
});

test('the badge is silent at zero and stops counting at nine', () => {
  assert.equal(badgeText(0), null);
  assert.equal(badgeText(3), '3');
  assert.equal(badgeText(10), '9+');
  assert.equal(bellLabel(0), 'Notifications');
  // The accessible name carries the real count the badge rounds off.
  assert.equal(bellLabel(14), 'Notifications, 14 unread');
});

test('unread is a missing readAt, and the Unread tab agrees', () => {
  const items = [{ id: 'a', createdAt: at(29), readAt: null }, { id: 'b', createdAt: at(29), readAt: at(29) }];
  assert.deepEqual(unreadOf(items).map((n) => n.id), ['a']);
  assert.deepEqual(items.filter(UNREAD_VIEW.match).map((n) => n.id), ['a']);
});

test('a row prints its time in the register of its heading', () => {
  assert.equal(rowTime(at(29, 14, 59, 40), now), 'Just now');
  assert.equal(rowTime(at(29, 14, 48), now), '12m ago');
  assert.equal(rowTime(at(29, 9), now), '6h ago');
  assert.equal(rowTime(at(28, 16, 5), now), '16:05');
  assert.match(rowTime(at(26, 9, 30), now), /^Mon 09:30$/);
  assert.equal(rowTime(at(2), now), '2 Oct');
  assert.equal(rowTime(new Date(2025, 11, 24).toISOString(), now), '24 Dec 2025');
});

test("a feed's headers ride on its GET, read and clear, and the first mount of a list fixes them", async () => {
  // The hook under a stand-in React: subscribing runs the store's first load, which is all a mount does here.
  const { stripTypeScriptTypes } = await import('node:module');
  const source = stripTypeScriptTypes(readFileSync(join(root, 'react/use-notification-feed.ts'), 'utf8'))
    .replace(/import \{ useCallback, useSyncExternalStore \} from "react";/, 'const { useCallback, useSyncExternalStore } = globalThis.__feedReact;')
    // A data: module cannot resolve its relative imports; the locale and the toast are stood in too.
    .replace(/import \{[^}]*\} from "\.\/notification-feed\.ts";/, 'const { arrivalKeys, arrivedRows } = globalThis.__feedReact;')
    .replace(/import \{ useLocale \} from "\.\/locale";/, 'const { useLocale } = globalThis.__feedReact;')
    .replace(/import \{ toastError \} from "\.\/toast-store";/, 'const { toastError } = globalThis.__feedReact;');
  // Each mount's unsubscribe is kept so the test unmounts them, and the pollers' intervals stop.
  const unmounts = [];
  globalThis.__feedReact = {
    arrivalKeys, arrivedRows,
    useCallback: (fn) => fn,
    useSyncExternalStore: (subscribe, get) => (unmounts.push(subscribe(() => {})), get()),
    useLocale: () => ({ messages: { notifications: { markReadFailed: 'read failed', clearFailed: 'clear failed' } } }),
    toastError: () => {},
  };
  const { useNotificationFeed } = await import(`data:text/javascript,${encodeURIComponent(source)}`);
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET', headers: { ...init.headers } });
    return new Response(JSON.stringify({ data: [{ id: 'n1', createdAt: at(29), readAt: null }] }));
  };
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const rows = (body) => body.data;
  try {
    const feed = useNotificationFeed({ list: '/api/notifications', rows, pollMs: 60_000, headers: { 'X-Communications-User': 'u1' } });
    // A second mount of the same list with other headers shares the first one's store, and its headers.
    useNotificationFeed({ list: '/api/notifications', rows, pollMs: 60_000, headers: { 'X-Communications-User': 'u2' } });
    await settle();
    feed.markRead(['n1']);
    await settle();
    feed.clear();
    await settle();
    const writes = calls.filter((c) => c.method !== 'GET');
    assert.deepEqual(writes.map((c) => [c.method, c.url]), [['POST', '/api/notifications/read'], ['DELETE', '/api/notifications']]);
    for (const c of calls) assert.equal(c.headers['X-Communications-User'], 'u1', `${c.method} ${c.url} carries the first mount's header`);
    for (const c of writes) assert.equal(c.headers['content-type'], 'application/json');

    // A feed that passes none (Corsac's, Pampas') sends what it always did.
    calls.length = 0;
    useNotificationFeed({ list: '/plain', rows, pollMs: 60_000 }).markRead();
    await settle();
    assert.deepEqual(calls.map((c) => [c.method, c.headers]), [['GET', {}], ['POST', { 'content-type': 'application/json' }], ['GET', {}]]);
  } finally {
    for (const unmount of unmounts) unmount();
    globalThis.fetch = realFetch;
    delete globalThis.__feedReact;
  }
});

test('a desktop notice fires once per row that arrives unread while the tab is hidden, never for the first load', async () => {
  const { stripTypeScriptTypes } = await import('node:module');
  const source = stripTypeScriptTypes(readFileSync(join(root, 'react/use-notification-feed.ts'), 'utf8'))
    .replace(/import \{ useCallback, useSyncExternalStore \} from "react";/, 'const { useCallback, useSyncExternalStore } = globalThis.__feedReact;')
    .replace(/import \{[^}]*\} from "\.\/notification-feed\.ts";/, 'const { arrivalKeys, arrivedRows } = globalThis.__feedReact;')
    .replace(/import \{ useLocale \} from "\.\/locale";/, 'const { useLocale } = globalThis.__feedReact;')
    .replace(/import \{ toastError \} from "\.\/toast-store";/, 'const { toastError } = globalThis.__feedReact;');
  const unmounts = [];
  globalThis.__feedReact = {
    arrivalKeys, arrivedRows,
    useCallback: (fn) => fn,
    useSyncExternalStore: (subscribe, get) => (unmounts.push(subscribe(() => {})), get()),
    useLocale: () => ({ messages: { notifications: { markReadFailed: 'read failed', clearFailed: 'clear failed' } } }),
    toastError: () => {},
  };
  const { useNotificationFeed } = await import(`data:text/javascript,${encodeURIComponent(`${source}\n// a module of its own`)}`);
  const row = (id, readAt = null) => ({ id, createdAt: at(29), readAt });
  let served = [row('old')];
  const realFetch = globalThis.fetch;
  const realDocument = globalThis.document;
  globalThis.fetch = async () => new Response(JSON.stringify({ data: served }));
  globalThis.document = { visibilityState: 'hidden' };
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const arrived = [];
  try {
    const feed = useNotificationFeed({ list: '/arrive', rows: (b) => b.data, pollMs: 60_000, onArrive: (r) => arrived.push(r.id) });
    await settle();
    assert.deepEqual(arrived, [], 'what was there before the page opened is not news');
    served = [row('new'), row('read', at(29)), row('old')];
    feed.load();
    await settle();
    assert.deepEqual(arrived, ['new'], 'only the new unread row');
    feed.load();
    await settle();
    assert.deepEqual(arrived, ['new'], 'a row is news once');
    globalThis.document = { visibilityState: 'visible' };
    served = [row('seen'), ...served];
    feed.load();
    await settle();
    assert.deepEqual(arrived, ['new'], 'a visible tab has the badge; no notice');
  } finally {
    for (const unmount of unmounts) unmount();
    globalThis.fetch = realFetch;
    globalThis.document = realDocument;
    delete globalThis.__feedReact;
  }
});

test('news is an unread row the last look did not see, and the first look has none', () => {
  const rows = [
    { id: 'a', createdAt: at(29), readAt: null },
    { id: 'b', createdAt: at(29), readAt: at(29, 11) },
    { id: 'c', createdAt: at(29), readAt: null },
  ];
  // A page load is never news, however much is unread.
  assert.deepEqual(arrivedRows(undefined, rows), []);
  // Only the unseen unread row; a row that arrived already read is not news either.
  assert.deepEqual(arrivedRows(arrivalKeys([rows[0]]), rows).map((r) => r.id), ['c']);
  assert.deepEqual(arrivedRows(arrivalKeys(rows), rows), []);
});

test('a repeat folded into an unread row (same id, createdAt moved) is news again; reading it or refetching is not', () => {
  const first = [{ id: 'v1', createdAt: at(29, 10), readAt: null }];
  const seen = arrivalKeys(first);
  assert.deepEqual(arrivedRows(seen, first), [], 'a refetch of identical rows announces nothing');
  assert.deepEqual(arrivedRows(seen, [{ ...first[0], readAt: at(29, 11) }]), [], 'marking read changes readAt only');
  assert.deepEqual(arrivedRows(seen, [{ ...first[0], createdAt: at(29, 12) }]).map((r) => r.id), ['v1'], 'a bumped createdAt has arrived again');
  assert.deepEqual(arrivedRows(arrivalKeys([{ id: 'x' }]), [{ id: 'x', readAt: null }]), [], 'no createdAt falls back to the id');
});

test('the polled feed announces a repeat folded into the same row, once', async () => {
  const { stripTypeScriptTypes } = await import('node:module');
  const source = stripTypeScriptTypes(readFileSync(join(root, 'react/use-notification-feed.ts'), 'utf8'))
    .replace(/import \{ useCallback, useSyncExternalStore \} from "react";/, 'const { useCallback, useSyncExternalStore } = globalThis.__feedReact;')
    .replace(/import \{[^}]*\} from "\.\/notification-feed\.ts";/, 'const { arrivalKeys, arrivedRows } = globalThis.__feedReact;')
    .replace(/import \{ useLocale \} from "\.\/locale";/, 'const { useLocale } = globalThis.__feedReact;')
    .replace(/import \{ toastError \} from "\.\/toast-store";/, 'const { toastError } = globalThis.__feedReact;');
  const unmounts = [];
  globalThis.__feedReact = {
    arrivalKeys, arrivedRows,
    useCallback: (fn) => fn,
    useSyncExternalStore: (subscribe, get) => (unmounts.push(subscribe(() => {})), get()),
    useLocale: () => ({ messages: { notifications: { markReadFailed: 'r', clearFailed: 'c' } } }),
    toastError: () => {},
  };
  const { useNotificationFeed } = await import(`data:text/javascript,${encodeURIComponent(`${source}\n// repeat`)}`);
  let served = [{ id: 'vm', createdAt: at(29, 10), readAt: null }];
  const realFetch = globalThis.fetch;
  const realDocument = globalThis.document;
  globalThis.fetch = async () => new Response(JSON.stringify({ data: served }));
  globalThis.document = { visibilityState: 'hidden' };
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const arrived = [];
  try {
    const feed = useNotificationFeed({ list: '/repeat', rows: (b) => b.data, pollMs: 60_000, onArrive: (r) => arrived.push(`${r.id}@${r.createdAt}`) });
    await settle();
    served = [{ id: 'vm', createdAt: at(29, 12), readAt: null }];
    feed.load();
    await settle();
    assert.deepEqual(arrived, [`vm@${at(29, 12)}`]);
    feed.load();
    await settle();
    assert.equal(arrived.length, 1, 'the same repeat is announced once');
    served = [{ id: 'vm', createdAt: at(29, 12), readAt: at(29, 13) }];
    feed.load();
    await settle();
    assert.equal(arrived.length, 1, 'reading it announces nothing');
  } finally {
    for (const unmount of unmounts) unmount();
    globalThis.fetch = realFetch;
    globalThis.document = realDocument;
    delete globalThis.__feedReact;
  }
});

test("the bell's announced set is keyed by arrival and bounded", () => {
  const tsx = readFileSync(join(root, 'react/Notifications.tsx'), 'utf8');
  assert.match(tsx, /announced\.has\(key\)/);
  assert.match(tsx, /ANNOUNCED_CAP/);
  assert.doesNotMatch(tsx, /announced\.(has|add)\(row\.id\)/);
});
