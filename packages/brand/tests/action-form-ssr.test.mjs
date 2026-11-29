/** A server-rendered ActionForm posts without JavaScript (react/ActionForm.tsx).
 * React renders a `<form>` that the browser can submit on its own only when `useActionState` is handed a server
 * action: what marks one is `$$FORM_ACTION`, which tells the server render where the form posts. #2726 wrapped the
 * action (to catch a throw) before React saw it, so every ActionForm rendered with nowhere to post until scripts ran,
 * and Admin's no-JS withdrawal did nothing. A stand-in server action here carries the same marker.
 * Run: node --test --test-isolation=none packages/brand/tests/action-form-ssr.test.mjs (the showroom supplies React and Vite). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as httpServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../tools/den-showroom/', import.meta.url));
const require = createRequire(`${root}package.json`);
const { createElement: h } = require('react');
const { renderToString } = require('react-dom/server');
const { createServer } = await import(require.resolve('vite'));

test('ActionForm renders a server action as a form that posts without JavaScript', async t => {
  const transport = httpServer();
  const server = await createServer({ root, configFile: `${root}vite.config.ts`, configLoader: 'runner', cacheDir: '/tmp/den-kit-action-form-ssr-vite-tests', optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: { server: transport }, watch: null }, appType: 'custom', logLevel: 'error' });
  t.after(() => server.close());
  const { ActionForm } = await server.ssrLoadModule('@brand/react/ActionForm.tsx');
  // A server reference as React's own: the marker, kept by `bind` (React binds the action to its state).
  const reference = (fn) => {
    fn.$$FORM_ACTION = () => ({ name: undefined, action: '/__server-action/withdraw', encType: 'multipart/form-data', method: 'POST', data: null });
    fn.bind = (...args) => reference(Function.prototype.bind.apply(fn, args));
    return fn;
  };
  const withdraw = reference(async () => ({ notice: 'Withdrawn.' }));
  const html = renderToString(h(ActionForm, { action: withdraw }, h('button', null, 'Withdraw')));
  assert.match(html, /<form[^>]*action="\/__server-action\/withdraw"/);
  assert.match(html, /<form[^>]*method="POST"/i);
  assert.doesNotMatch(html, /action="javascript:/);
});
