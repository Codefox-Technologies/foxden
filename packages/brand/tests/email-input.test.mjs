// The suite's one rule for a plain address (react/email-input.ts): what the
// browser's type="email" lets through and every server here refuses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMAIL_PATTERN, emailValidity, isEmailAddress } from '../react/email-input.ts';

test('a plain address passes', () => {
  for (const ok of ['dana@northwind.com', 'a.b+c@mail.example.co.uk', ' tess@corsac.ai ']) assert.ok(isEmailAddress(ok), ok);
});

test('an address the browser takes but no server delivers to is refused', () => {
  for (const bad of ['dana@northwind', 'dana@', '@northwind.com', 'dana northwind@x.com', 'dana@northwind.', 'dana@.com', 'a@b@c.com'])
    assert.ok(!isEmailAddress(bad), bad);
});

test('the native pattern compiles under the v flag browsers use for pattern=""', () => {
  assert.doesNotThrow(() => new RegExp(`^(?:${EMAIL_PATTERN})$`, 'v'));
});

test('validity: empty is left to required, a wrong address says what one looks like', () => {
  assert.equal(emailValidity(''), '');
  assert.equal(emailValidity('dana@northwind.com'), '');
  assert.equal(emailValidity('dana@northwind'), 'Enter an email address, like name@example.com.');
});
