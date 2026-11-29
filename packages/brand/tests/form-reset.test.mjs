// packages/brand/tests/form-reset.test.mjs
//
// A controlled control re-applies its value after a native form reset. The
// re-apply must wait for the reset to finish: a microtask queued in the reset
// listener runs before the browser restores the fields, and was overwritten
// (the controlled radio group posted its default after a reset).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onFormReset } from '../react/form-reset.ts';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('runs after the reset, not in the listener or its microtask', async () => {
  const form = new EventTarget();
  let ran = 0;
  onFormReset(form, () => ran++);
  form.dispatchEvent(new Event('reset', { cancelable: true }));
  assert.equal(ran, 0);
  await Promise.resolve();
  assert.equal(ran, 0);
  await tick();
  assert.equal(ran, 1);
});

test('does nothing when the reset was cancelled, and stops when cleaned up', async () => {
  const form = new EventTarget();
  let ran = 0;
  const stop = onFormReset(form, () => ran++);
  const cancelled = new Event('reset', { cancelable: true });
  form.addEventListener('reset', (event) => event.preventDefault(), { once: true });
  form.dispatchEvent(cancelled);
  await tick();
  assert.equal(ran, 0);
  stop();
  form.dispatchEvent(new Event('reset', { cancelable: true }));
  await tick();
  assert.equal(ran, 0);
});
