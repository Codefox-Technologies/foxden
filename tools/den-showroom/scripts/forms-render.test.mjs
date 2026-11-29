/** Server-rendering contracts for the opt-in form kit. Run from the showroom:
 * node scripts/forms-render.test.mjs
 * Browser interaction and screenshots are a separate gate.
 */
import assert from 'node:assert/strict';
import { createServer as createHttpServer } from 'node:http';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
// Attach Vite's hot channel to an unbound server: rendering opens no sockets.
const transport = createHttpServer();
const server = await createServer({ root, configFile: `${root}vite.config.ts`, server: { middlewareMode: true, hmr: { server: transport }, watch: null }, appType: 'custom', logLevel: 'error' });
try {
  const { Field } = await server.ssrLoadModule('@brand/react/Form.tsx');
  const { Input, Textarea, NumberInput, PasswordInput, SearchInput } = await server.ssrLoadModule('@brand/react/inputs.tsx');
  const { CheckboxGroup, RadioGroup, Radio, Switch } = await server.ssrLoadModule('@brand/react/Choice.tsx');
  const { Link } = await server.ssrLoadModule('@brand/react/Link.tsx');
  const { Kbd } = await server.ssrLoadModule('@brand/react/Kbd.tsx');
  const { Spinner } = await server.ssrLoadModule('@brand/react/Spinner.tsx');
  const field = render(h(Field, { id: 'email', label: 'Work email', hint: 'Your work address', error: 'Complete the address', required: true, disabled: true }, h(Input, { name: 'email', defaultValue: 'priya@', 'aria-describedby': 'extra' })));
  assert.match(field, /<label[^>]*for="email"/);
  assert.match(field, /<input[^>]*id="email"[^>]*disabled=""[^>]*required=""[^>]*aria-invalid="true"[^>]*aria-describedby="extra email-hint email-error"/);
  assert.match(field, /id="email-hint"/);
  assert.match(field, /id="email-error"/);
  assert.match(render(h(Field, { id: 'outer', label: 'Name' }, h(Input, { id: 'explicit' }))), /for="explicit"/);
  const native = render(h(Field, { label: 'Time zone', id: 'zone', required: true }, h('select', { name: 'zone' }, h('option', null, 'London'))));
  assert.match(native, /<select[^>]*id="zone"[^>]*required=""/);
  const soft = render(h(Textarea, { name: 'bio', maxLength: 5, softLimit: true, showCount: true, defaultValue: '123456', autoGrow: true, rows: 2, maxRows: 4 }));
  assert.doesNotMatch(soft, /maxLength=/i);
  assert.match(soft, /data-tone="danger"/);
  assert.match(soft, /--fx-textarea-rows:2/);
  assert.match(render(h(Textarea, { maxLength: 5 })), /maxLength="5"/i);
  const number = render(h(NumberInput, { name: 'budget', defaultValue: '12.50', min: 0, max: 100, step: 0.01, unit: 'days' }));
  assert.match(number, /type="text"[^>]*inputMode="decimal"[^>]*role="spinbutton"/);
  assert.match(number, /aria-valuenow="12.5"/);
  assert.equal((number.match(/type="button"/g) ?? []).length, 2);
  assert.match(render(h(PasswordInput, { name: 'password', defaultValue: 'secret' })), /aria-label="Show password" aria-pressed="false"/);
  assert.match(render(h(SearchInput, { loading: true })), /data-fx-search="true"/);
  assert.match(render(h(SearchInput)), /class="fx-input-keycap fx-kbd"/);
  const group = render(h(RadioGroup, { name: 'plan', legend: 'Plan', defaultValue: 'a', error: 'Choose again' }, h(Radio, { value: 'a', label: 'Team' }), h(Radio, { value: 'b', label: 'Organisation' })));
  assert.equal((group.match(/name="plan"/g) ?? []).length, 2);
  assert.equal((group.match(/checked=""/g) ?? []).length, 1);
  assert.match(group, /aria-invalid="true"/);
  const namedGroup = render(h(Field, { id: 'channels', label: 'Channels', required: true }, h(CheckboxGroup, { options: [{ value: 'email', label: 'Email' }, { value: 'inbox', label: 'Inbox' }] })));
  assert.match(namedGroup, /aria-labelledby="channels-label"/);
  assert.doesNotMatch(namedGroup, /required=""/, 'checkbox group must not make every option required');
  const explicitInvalid = render(h(RadioGroup, { 'aria-invalid': 'grammar', options: [{ value: 'a', label: 'A' }] }));
  assert.equal((explicitInvalid.match(/aria-invalid="grammar"/g) ?? []).length, 2);
  assert.match(number, /pattern="/);
  const boxes = render(h(CheckboxGroup, { name: 'channels', defaultValue: ['email'], options: [{ value: 'email', label: 'Email' }, { value: 'inbox', label: 'Inbox' }] }));
  assert.equal((boxes.match(/name="channels"/g) ?? []).length, 2);
  assert.equal((boxes.match(/checked=""/g) ?? []).length, 1);
  assert.match(render(h(Switch, { label: 'Digest', name: 'digest', defaultChecked: true })), /type="checkbox" role="switch"/);
  const link = render(h(Link, { external: true, asChild: true }, h('a', { href: '/guide', target: '_self', rel: 'author' }, 'Guide')));
  assert.match(link, /target="_blank"/);
  assert.match(link, /rel="author noreferrer noopener"/);
  assert.match(link, /class="[^"]*\bfx-link-arrow\b/);
  assert.match(link, /\(opens in a new tab\)/);
  assert.equal((render(h(Kbd, { keys: ['mod', 'K'] })).match(/class="fx-kbd"/g) ?? []).length, 2);
  assert.match(render(h(Spinner, { label: 'Loading settings' })), /role="status"/);
  console.log('Form render contracts passed.');
} finally {
  await server.close();
}
