import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SESSION_CHECK_GAP_MS, safeSignInPath, sessionCheckDue } from '../react/session-watch-state.ts';
import { noAccessEntry, signInErrorCopy } from '../react/messages/signIn.ts';

test('a session check is never due while hidden or twice inside the gap', () => {
  assert.equal(sessionCheckDue(10_000, 0, false), true);
  assert.equal(sessionCheckDue(10_000, 0, true), false);
  assert.equal(sessionCheckDue(10_000, 10_000 - SESSION_CHECK_GAP_MS + 1, false), false);
  assert.equal(sessionCheckDue(10_000, 10_000 - SESSION_CHECK_GAP_MS, false), true);
});

test('only a same-origin path is followed from a session answer', () => {
  assert.equal(safeSignInPath('/login?signed_out=1'), '/login?signed_out=1');
  for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example', 'login', '', null, 3]) assert.equal(safeSignInPath(bad), null);
});

test('a no-access refusal leaves the doors only while connected to Admin', () => {
  assert.deepEqual(noAccessEntry('refused', 'https://admin.example/'), { title: 'No access', label: 'Back to your Foxden apps', href: 'https://admin.example/' });
  assert.ok(noAccessEntry('no_grant', 'https://admin.example/'));
  assert.equal(noAccessEntry('refused', null), null);
  assert.equal(noAccessEntry('invalid', 'https://admin.example/'), null);
  assert.equal(noAccessEntry(undefined, 'https://admin.example/'), null);
});

test('the refused sentence does not say "yet", which a suspended person was told too', () => {
  assert.doesNotMatch(signInErrorCopy('Corsac Sign').refused, /\byet\b/);
});
